using Acme.Domain.Catalog.Aggregates;

namespace Acme.CoreTests.DataBuilder;

public sealed class ProductBuilder
{
    private ProductId _id = ProductId.Create();
    private OrganizationId _organizationId = OrganizationId.From(Guid.NewGuid());
    private ProductStatus _status = ProductStatus.Published;

    public ProductBuilder WithId(ProductId id) { _id = id; return this; }
    public ProductBuilder InOrganization(OrganizationId organizationId) { _organizationId = organizationId; return this; }
    public ProductBuilder WithStatus(ProductStatus status) { _status = status; return this; }

    public Product Build() =>
        Product.Restore(_id, _organizationId, "Desk lamp", _status, _status == ProductStatus.Archived ? DateTimeOffset.UnixEpoch : null);
}
