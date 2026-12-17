using Acme.Application.Catalog.Products.ArchiveProduct;
using Acme.CoreTests.DataBuilder;
using Acme.CoreTests.Doubles;
using Acme.Domain.Catalog.Aggregates;

namespace Acme.UnitTests.Catalog.Products.ArchiveProduct;

public sealed class ArchiveProductCommandHandlerFixture
{
    public static readonly DateTimeOffset Now = new(2026, 10, 9, 8, 0, 0, TimeSpan.Zero);

    public OrganizationId Organization { get; } = OrganizationId.From(Guid.NewGuid());
    public MockProductRepository Products { get; } = new();

    public Product Given(ProductStatus status, OrganizationId? organization = null)
    {
        var product = new ProductBuilder().InOrganization(organization ?? Organization).WithStatus(status).Build();
        Products.With(product);
        return product;
    }

    public Task<ProductId> Archive(ProductId id) =>
        new ArchiveProductCommandHandler(Products, new FixedUserContext(Organization.Value), new FixedClock(Now))
            .Handle(new ArchiveProductCommand(id), CancellationToken.None);
}
