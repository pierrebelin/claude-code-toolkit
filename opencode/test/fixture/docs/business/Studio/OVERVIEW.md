# Studio

Studio is where an organisation draws module diagrams whose nodes reference its products. A diagram belongs to its organisation and only shows that organisation's products (CAT-RM-001).

## Vocabulary <!-- kit:vocabulary -->

<!-- kit:cols term,definition -->
| Term | Definition |
|------|------------|
| Module diagram | Drawing of a module, made of nodes and the links between them |
| Diagram node | Box of a diagram; a product node references a product by its id |
| Read-only node | Node whose product is archived: displayed, never edited |

## Lifecycle

A product node is editable while its product is published, read-only once it is archived (STU-RM-001).

## Key aggregates

- `ModuleDiagram` — organisation, its `DiagramNode` items, each one referencing at most one product by id.

## Relations <!-- kit:relations -->

- Catalog — upstream: a product archived in the catalogue turns the nodes referencing it read-only.
