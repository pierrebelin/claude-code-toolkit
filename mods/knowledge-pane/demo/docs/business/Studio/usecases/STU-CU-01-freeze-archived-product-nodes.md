# STU-CU-01 — Freeze the nodes of an archived product

When a product is archived in the catalogue, every diagram node referencing it turns read-only; the diagram keeps displaying it.

## Rules

Also applies: CAT-RM-001 — only the nodes of the product's own organisation are reached.

### STU-RM-001 — A node referencing an archived product is read-only
Outcome: editing it fails with `DiagramNodeReadOnlyException`; it keeps its label and position.

## Handlers <!-- kit:handlers -->

- `FreezeArchivedProductNodesEventHandler`: on `ProductArchived`, load the diagrams referencing the product (organisation scope), `ModuleDiagram.FreezeNodes(productId)`, save. 1 read + n writes.
