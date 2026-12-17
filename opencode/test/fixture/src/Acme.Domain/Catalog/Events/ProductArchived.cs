using Acme.Domain.Catalog.Aggregates;
using Acme.Domain.Core;

namespace Acme.Domain.Catalog.Events;

public sealed record ProductArchived(ProductId Id, DateTimeOffset ArchivedAt) : DomainEvent<ProductId>(Id);
