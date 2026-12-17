using Acme.Application.Core;
using Acme.Domain.Catalog.Aggregates;
using Acme.Domain.Catalog.Repositories;

namespace Acme.Application.Catalog.Products.ArchiveProduct;

public sealed class ArchiveProductCommandHandler(IProductRepository products, IUserContextAccessor userContext, IClock clock)
    : CommandHandler<ArchiveProductCommand, ProductId>
{
    protected override async Task<ProductId> HandleCommand(ArchiveProductCommand command, CancellationToken ct)
    {
        var product = await products.GetById(OrganizationId.From(userContext.OrganizationId), command.ProductId, ct);
        product.Archive(clock.Now);
        await products.Save(product.PullEvents(), ct);
        return product.Id;
    }
}
