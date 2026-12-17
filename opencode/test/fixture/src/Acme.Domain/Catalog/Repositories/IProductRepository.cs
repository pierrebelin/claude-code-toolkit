using Acme.Domain.Catalog.Aggregates;
using Acme.Domain.Core;

namespace Acme.Domain.Catalog.Repositories;

public interface IProductRepository
{
    /// <exception cref="Exceptions.ProductNotFoundException">No product with this id in the organisation.</exception>
    Task<Product> GetById(OrganizationId organizationId, ProductId id, CancellationToken ct);

    Task Save(List<IDomainEvent<ProductId>> events, CancellationToken ct);
}
