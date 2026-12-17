using Acme.Domain.Catalog.Aggregates;
using Acme.Domain.Catalog.Events;
using Acme.Domain.Catalog.Exceptions;

namespace Acme.UnitTests.Catalog.Products.ArchiveProduct;

public sealed class ArchiveProductCommandHandlerTests
{
    private readonly ArchiveProductCommandHandlerFixture _fixture = new();

    [Fact]
    [Trait("RM", "ArchiveProduct/RM-01")]
    public async Task Archiving_a_published_product_saves_ProductArchived()
    {
        var product = _fixture.Given(ProductStatus.Published);

        await _fixture.Archive(product.Id);

        var archived = Assert.IsType<ProductArchived>(Assert.Single(_fixture.Products.SavedEvents));
        Assert.Equal(product.Id, archived.Id);
        Assert.Equal(ArchiveProductCommandHandlerFixture.Now, archived.ArchivedAt);
    }

    [Fact]
    [Trait("RM", "ArchiveProduct/RM-01")]
    public async Task Archiving_a_draft_product_is_refused()
    {
        var product = _fixture.Given(ProductStatus.Draft);

        await Assert.ThrowsAsync<ProductNotPublishedException>(() => _fixture.Archive(product.Id));
        Assert.Empty(_fixture.Products.SavedEvents);
    }

    [Fact]
    [Trait("RM", "ArchiveProduct/RM-02")]
    public async Task Archiving_a_product_of_another_organisation_is_not_found()
    {
        var product = _fixture.Given(ProductStatus.Published, OrganizationId.From(Guid.NewGuid()));

        await Assert.ThrowsAsync<ProductNotFoundException>(() => _fixture.Archive(product.Id));
    }
}
