using Acme.Domain.Catalog.Events;
using Acme.Domain.Catalog.Exceptions;
using Acme.Domain.Core;

namespace Acme.Domain.Catalog.Aggregates;

public sealed class Product : AggregateRoot<ProductId>
{
    private Product(ProductId id, OrganizationId organizationId, string name, ProductStatus status, DateTimeOffset? archivedAt)
        : base(id)
    {
        OrganizationId = organizationId;
        Name = name;
        Status = status;
        ArchivedAt = archivedAt;
    }

    public OrganizationId OrganizationId { get; }
    public string Name { get; private set; }
    public ProductStatus Status { get; private set; }
    public DateTimeOffset? ArchivedAt { get; private set; }

    public static Product Restore(ProductId id, OrganizationId organizationId, string name, ProductStatus status, DateTimeOffset? archivedAt) =>
        new(id, organizationId, name, status, archivedAt);

    public void Archive(DateTimeOffset now)
    {
        if (Status != ProductStatus.Published)
            throw new ProductNotPublishedException(Id);

        Status = ProductStatus.Archived;
        ArchivedAt = now;
        Raise(new ProductArchived(Id, now));
    }
}
