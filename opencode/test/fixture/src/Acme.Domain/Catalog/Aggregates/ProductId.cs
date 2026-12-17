using Acme.Domain.Core;

namespace Acme.Domain.Catalog.Aggregates;

public sealed record ProductId(Guid Value) : EntityId<ProductId>(Value)
{
    public static ProductId Create() => new(Guid.NewGuid());

    public static ProductId From(Guid value) => new(value);
}

public sealed record OrganizationId(Guid Value)
{
    public static OrganizationId From(Guid value) => new(value);
}
