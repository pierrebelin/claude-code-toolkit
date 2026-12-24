#!/usr/bin/env python3
"""Retakes the screenshots of the plan page (docs/screenshots/plan-page-*.png) from the real `cctoolkit plan-review`.

Builds a throwaway git repository holding a fictional plan caught mid-run — two batches delivered, one running, one
blocked on a question, two to come —, serves it with this checkout's `scripts/plan-review.py` and photographs the page
in a headless Chromium, light theme, words in English.

    python dev/plan-page-screenshots.py                      # every view
    python dev/plan-page-screenshots.py overview live        # some views only
    python dev/plan-page-screenshots.py --out /tmp/shots
    python dev/plan-page-screenshots.py --serve              # the demo repository served until Enter, to click around

Needs `playwright` and `pillow` (`python -m pip install playwright pillow`), and a Chromium: `python -m playwright
install chromium`, or `--browser <path>` of one already installed.
A maintainer tool for this checkout: never shipped, never a `cctoolkit` command.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CODE = "product-archiving"
WIDTH, SCALE = 1280, 2

# --- The plan ----------------------------------------------------------------------------------------
# One behaviour: (id, text, rules, test class, [(method, body)]). The page derives the rest from the sheets, git and
# the work file, as it does for a real run.

RULES = {
    "CAT-RM-001": "A product is visible only to its organisation",
    "CAT-RM-003": "Only a published product can be archived",
    "CAT-RM-004": "An archived product is absent from the listing",
    "CAT-RM-005": "Only an archived product can be restored",
    "CAT-RM-006": "A bulk archive skips the products it cannot archive",
    "STU-RM-002": "A diagram node of an archived product is frozen",
}


def fact(name, *lines):
    body = "\n".join(f"        {x}" if x else "" for x in lines)
    return f"    [Fact]\n    public async Task {name}()\n    {{\n{body}\n    }}\n"


BATCHES = [
    ("F1", "Archive a product", [], [
        ("C1", "A manager archives a published product of their organisation", "CAT-RM-003, CAT-RM-001", "ArchiveProductTests", [
            ("ShouldSaveProductArchivedEvent_WhenProductIsPublished", [
                "var product = _fixture.GivenProduct(x => x.Published());", "",
                "await _fixture.Handle(new ArchiveProductCommand(product.Id));", "",
                "Assert.Equal(new ProductArchived(product.Id, _fixture.Now), Assert.Single(_fixture.SavedEvents));"]),
            ("ShouldThrowProductNotPublishedException_WhenProductIsDraft", [
                "var product = _fixture.GivenProduct(x => x.Draft());", "",
                "await Assert.ThrowsAsync<ProductNotPublishedException>(",
                "    () => _fixture.Handle(new ArchiveProductCommand(product.Id)));"]),
        ]),
        ("C2", "An archived product is stored with the archived status", "CAT-RM-003", "SaveTests", [
            ("ShouldPersistArchivedStatus_WhenProductArchivedEventIsSaved", [
                "var stored = await _fixture.SaveAndReload(new ProductArchived(_fixture.ProductId, _fixture.Now));", "",
                'Assert.Equal("Archived", stored.Status);']),
        ]),
    ]),
    ("F2", "Restore an archived product", ["F1"], [
        ("C1", "A manager restores an archived product", "CAT-RM-005, CAT-RM-001", "RestoreProductTests", [
            ("ShouldSaveProductRestoredEvent_WhenProductIsArchived", [
                "var product = _fixture.GivenProduct(x => x.Archived());", "",
                "await _fixture.Handle(new RestoreProductCommand(product.Id));", "",
                "Assert.Equal(new ProductRestored(product.Id), Assert.Single(_fixture.SavedEvents));"]),
            ("ShouldThrowProductNotArchivedException_WhenProductIsPublished", [
                "var product = _fixture.GivenProduct(x => x.Published());", "",
                "await Assert.ThrowsAsync<ProductNotArchivedException>(",
                "    () => _fixture.Handle(new RestoreProductCommand(product.Id)));"]),
        ]),
        ("C2", "The restore route answers 204 on a valid request", "CAT-RM-005", "RestoreProductRouteTests", [
            ("ShouldReturnNoContent_WhenRestoreRequestIsValid", [
                'var response = await _client.PostAsync($"/products/{_productId}/restore", null);', "",
                "Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);"]),
        ]),
    ]),
    ("F3", "Hide archived products from the catalogue", ["F1"], [
        ("C1", "The catalogue listing leaves archived products out", "CAT-RM-004", "ListCatalogueTests", [
            ("ShouldReturnPublishedProductsOnly_WhenOneIsArchived", [
                "_fixture.GivenProduct(x => x.Archived());", "var kept = _fixture.GivenProduct(x => x.Published());", "",
                "var listing = await _fixture.Handle(new ListCatalogueQuery());", "",
                "Assert.Equal(kept.Id, Assert.Single(listing.Products).Id);"]),
        ]),
        ("C2", "The total of the listing counts published products only", "CAT-RM-004", "ListCatalogueTests", [
            ("ShouldCountPublishedProductsOnly_WhenOneIsArchived", [
                "_fixture.GivenProduct(x => x.Archived());", "_fixture.GivenProduct(x => x.Published());", "",
                "var listing = await _fixture.Handle(new ListCatalogueQuery());", "",
                "Assert.Equal(1, listing.Total);"]),
        ]),
        ("C3", "A product page opened by its link says it is archived", "CAT-RM-004", "GetProductTests", [
            ("ShouldReturnArchivedStatus_WhenProductIsArchived", []),
        ]),
        ("C4", "The search leaves archived products out", "CAT-RM-004", "SearchProductsTests", [
            ("ShouldReturnNothing_WhenOnlyMatchIsArchived", []),
        ]),
    ]),
    ("F4", "Freeze the diagram nodes of an archived product", ["F1"], [
        ("C1", "Archiving a product freezes its nodes in every diagram", "STU-RM-002", "FreezeNodesTests", [
            ("ShouldFreezeEveryNode_WhenProductIsArchived", []),
        ]),
        ("C2", "A frozen node refuses a move", "STU-RM-002", "MoveNodeTests", [
            ("ShouldThrowNodeFrozenException_WhenNodeIsFrozen", []),
        ]),
    ]),
    ("F5", "Archive several products at once", ["F2", "F3"], [
        ("C1", "A manager archives a selection, drafts are skipped", "CAT-RM-006", "ArchiveProductsTests", [
            ("ShouldSkipDrafts_WhenSelectionMixesStatuses", []),
        ]),
    ]),
    ("F6", "Unfreeze the nodes of a restored product", ["F2", "F4"], [
        ("C1", "Restoring a product frees its nodes", "STU-RM-002", "UnfreezeNodesTests", [
            ("ShouldUnfreezeEveryNode_WhenProductIsRestored", []),
        ]),
    ]),
]

QUESTION = {
    "batch": "F4", "repo": "", "kind": "stop", "context": "a diagram may be open while its product is archived",
    "questions": [{
        "id": "q1", "severity": "Blocking", "evidence": "",
        "question": "A user is editing a diagram when one of its products is archived. What happens to the moves they have not saved yet?",
        "options": ["Refuse them: the node is frozen at once", "Accept them: the node freezes when the diagram is next opened"],
        "recommendation": "Refuse them: the node is frozen at once"}],
}

REPORTS = {
    "F1": """## STATUS — DONE

Verdict: VALID

## Irreversible choices

- Cycle C2 — products stored with the legacy status `Hidden` are rewritten `Archived` on their next save, the old value is not kept (the listing hides both alike)

## To validate

- Assumptions — H1: the archive date comes from the server's clock, not from the request (nothing in the spec)

## Decided alone

- GREEN C1 — `ProductBuilder` gets an `Archived()` method

## Audit gaps

None.
""",
    "F2": """## STATUS — DONE

Verdict: VALID

## To validate

- Cycle C1 — a restored product comes back published, with its former publication date (the spec only says it is visible again)

## Audit gaps

- Major — Correctness — Restoring a product another manager restored a second earlier answers 500 instead of 409 (evidence: `RestoreProduct.cs:31`). Fix: catch the concurrency conflict in the route; not applied.
""",
}


def test_file(name, methods):
    return (f"namespace Catalog.UnitTests;\n\npublic class {name}\n{{\n    private readonly {name[:-5]}Fixture _fixture = new();\n\n"
            + "\n".join(fact(m, *body) for m, body in methods) + "}\n")


def git(repo, *args):
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=demo", "-c", "user.email=demo@example.invalid",
                    "-c", "commit.gpgsign=false", *args], check=True, stdout=subprocess.DEVNULL)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def tests_of(batch):
    """{class: [(method, body)]} of a batch, one file per class."""
    out = {}
    for _, _, _, cls, methods in batch[3]:
        out.setdefault(cls, []).extend(methods)
    return out


def build(repo):
    """The demo repository, its run stopped a minute ago."""
    folder, now = repo / "todo" / CODE, time.time()
    git(repo.parent, "init", "-q", "-b", "main", str(repo))
    write(repo / ".claude" / "kit.config.json", json.dumps({"language": {"docs": "en"}}))
    write(repo / ".gitignore", "todo/*/run/\n")
    write(folder / f"SPEC-{CODE}.md", "# Product archiving\n\n" + "\n".join(f"### {k} — {v}\n" for k, v in RULES.items()))
    done = ("F1", "F2")
    rows = "\n".join(f"| {i} | {t} | {', '.join(d) or '—'} | sequential |" for i, t, d, _ in BATCHES)
    heads = "\n\n".join(f"### Batch {i} — {t} — {'✅ DONE' if i in done else '⬜'}" for i, t, _, _ in BATCHES)
    write(folder / "PRD-ARCH-PLAN.md", "# PRD-ARCH-PLAN — Product archiving\n\n### Batch execution\n\n"
          f"| Batch | Intent | Depends on | Execution |\n|---|---|---|---|\n{rows}\n\n{heads}\n")
    for bid, title, _, cycles in BATCHES:
        block = {"cycles": [{"id": c, "behaviour": text, "rmcu": rules, "level": "UT", "methods": [f"{cls}.{m}" for m, _ in methods]}
                            for c, text, rules, cls, methods in cycles]}
        write(folder / f"PRD-ARCH-PLAN-{bid}.md", f"# PRD-ARCH-PLAN-{bid} — {title}{' — ✅ DONE' if bid in done else ''}\n\n"
              f"Production: `Product.cs`, `ProductRepository.cs`\n\n## Cycles\n\n```json\n{json.dumps(block, indent=1)}\n```\n")
    listing = repo / "tests" / "Catalog" / "ListProductsRouteTests.cs"
    before = [("ShouldReturnEveryProduct_WhenListingIsAsked", [
        'var listing = await _client.GetFromJsonAsync<Listing>("/products");', "", "Assert.Equal(3, listing.Total);"])]
    write(listing, test_file("ListProductsRouteTests", before))
    write(repo / "src" / "Product.cs", "public class Product { }\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "chore: plan of the product archiving")

    for bid in done:
        batch = next(b for b in BATCHES if b[0] == bid)
        for cls, methods in tests_of(batch).items():
            write(repo / "tests" / "Catalog" / f"{cls}.cs", test_file(cls, methods))
        if bid == "F2":  # a test no behaviour of the sheet explains: the page asks to look at it
            write(listing, test_file("ListProductsRouteTests", [(before[0][0], [*before[0][1][:2], "Assert.Equal(2, listing.Total);"])]))
        write(repo / "src" / "Product.cs", f"public class Product {{ /* {bid} */ }}\n")
        git(repo, "add", "-A")
        git(repo, "commit", "-qm", f"feat({CODE}): batch {bid}")
    running = tests_of(BATCHES[2])["ListCatalogueTests"]
    write(repo / "tests" / "Catalog" / "ListCatalogueTests.cs", test_file("ListCatalogueTests", running))
    write(repo / "src" / "ProductRepository.cs", "public class ProductRepository { }\n")

    lines = []

    def log(minutes, kind, batch=None, **more):
        lines.append({"kind": kind, **({"batch": batch} if batch else {}), **more, "at": now - minutes * 60})

    def cycle(minutes, bid, index, green=False):
        _, text, _, cls, methods = next(b for b in BATCHES if b[0] == bid)[3][index]
        state = {"behaviour": text, "red": {"table": [{"test": f"{cls}.{m}", "case": ""} for m, _ in methods]}}
        log(minutes, "cycle", bid, slug=f"c{index + 1}", state={**state, **({"green": {"status": "GREEN"}} if green else {})})

    log(96, "journal", run="2026-01-01-0900", text="run started")
    for bid, times in (("F1", (94, 86, 80, 74)), ("F2", (68, 60, 55, 49))):
        for i, at in enumerate(times):
            cycle(at, bid, i // 2, green=bool(i % 2))
        log(times[-1] - 5, "closing", bid)
    cycle(40, "F4", 0)
    log(34, "attempt", "F4", n=1, step="GREEN C1", reason="the test of an open diagram still fails: its moves are saved after the freeze")
    log(31, "question", "F4", id="F4-1", payload=QUESTION)
    log(30.9, "journal", run="2026-01-01-0900", text=f"F4 ✗ — set aside — {QUESTION['context']}")
    cycle(22, "F3", 0)
    cycle(15, "F3", 0, green=True)
    cycle(9, "F3", 1)
    log(3, "attempt", "F3", n=1, step="GREEN C2", reason="the total is still read before the filter on the status")
    run = folder / "run"
    write(run / ".work.jsonl", "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in sorted(lines, key=lambda x: x["at"])))
    for bid, text in REPORTS.items():
        write(run / "batches" / f"{bid}.md", text)
    return folder / "PRD-ARCH-PLAN.md"


# --- The views ---------------------------------------------------------------------------------------
# Each one is an address of the page, what to do there, and the heading to cut the image above (None: the whole page).

def unfold(page):
    page.locator("details.row > summary").first.click()
    page.locator("details.row details.t > summary").first.click()


def judge(page):
    page.locator("details.g > summary").first.click()


VIEWS = {
    "overview": ("", None, "To do"),
    "live": ("/F3/live", None, None),
    "behaviours": ("/F1/beh", unfold, None),
    "judge": ("/F2/chk", judge, None),
}


def shoot(address, views, out, browser_path):
    from PIL import Image
    from playwright.sync_api import sync_playwright

    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=browser_path)
        for name in views:
            hash_, act, until = VIEWS[name]
            page = browser.new_page(viewport={"width": WIDTH, "height": 500}, device_scale_factor=SCALE,
                                    color_scheme="light", locale="en-GB", reduced_motion="reduce")
            page.set_default_timeout(5000)
            page.goto(address + hash_)
            page.locator("main h1, main h2").first.wait_for()
            if act:
                act(page)
            page.mouse.move(0, 0)
            page.evaluate("document.activeElement && document.activeElement.blur()")
            target = out / f"plan-page-{name}.png"
            height = page.evaluate("document.documentElement.scrollHeight")
            page.set_viewport_size({"width": WIDTH, "height": height})  # the list of batches is as tall as the window
            if until:
                height = int(page.locator("main .grp", has_text=until).first.bounding_box()["y"]) - 12
            page.screenshot(path=target, clip={"x": 0, "y": 0, "width": WIDTH, "height": height})
            page.close()
            with Image.open(target) as image:
                small = image.convert("RGB").quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
            small.save(target, optimize=True)
            print(f"{target.as_posix()}  {small.size[0]}x{small.size[1]}")
        browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("views", nargs="*", help=f"among {', '.join(VIEWS)}; all by default")
    parser.add_argument("--out", type=Path, default=ROOT / "docs" / "screenshots")
    parser.add_argument("--browser", help="path of a Chromium, playwright's own by default")
    parser.add_argument("--serve", action="store_true", help="serve the demo repository until Enter, no screenshot")
    options = parser.parse_args()
    unknown = [name for name in options.views if name not in VIEWS]
    if unknown:
        parser.error(f"unknown view: {', '.join(unknown)}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        repo = Path(tmp).resolve() / "catalog"
        plan = build(repo)
        env = {**os.environ, "CLAUDE_PROJECT_DIR": str(repo)}
        command = [sys.executable, str(ROOT / "scripts" / "plan-review.py")]
        try:
            answer = subprocess.run([*command, str(plan), "--no-open", "--port", "18850"], cwd=repo, env=env,
                                    capture_output=True, text=True).stdout.strip()
            if not answer.startswith("page=http"):
                sys.exit(answer or "plan-review gave no address")
            (repo / "todo" / CODE / "run" / ".waiting").touch()  # the run waits for the answer, as `run-question take` says
            if options.serve:
                input(f"{answer[5:]}\nEnter to stop ")
            else:
                shoot(answer[5:], options.views or list(VIEWS), options.out, options.browser)
        finally:
            subprocess.run([*command, "--stop"], cwd=repo, env=env, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
