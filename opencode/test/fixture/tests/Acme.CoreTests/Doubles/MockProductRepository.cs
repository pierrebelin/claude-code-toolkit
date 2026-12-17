using Acme.Domain.Catalog.Aggregates;
using Acme.Domain.Catalog.Exceptions;
using Acme.Domain.Catalog.Repositories;
using Acme.Domain.Core;

namespace Acme.CoreTests.Doubles;

public sealed class MockProductRepository : IProductRepository
{
    private readonly List<Product> _products = [];

    public List<IDomainEvent<ProductId>> SavedEvents { get; } = [];

    public MockProductRepository With(Product product)
    {
        _products.Add(product);
        return this;
    }

    public Task<Product> GetById(OrganizationId organizationId, ProductId id, CancellationToken ct) =>
        Task.FromResult(_products.SingleOrDefault(p => p.Id == id && p.OrganizationId == organizationId) ?? throw new ProductNotFoundException(id));

    public Task Save(List<IDomainEvent<ProductId>> events, CancellationToken ct)
    {
        SavedEvents.AddRange(events);
        return Task.CompletedTask;
    }
}

public sealed class FixedClock(DateTimeOffset now) : Application.Core.IClock
{
    public DateTimeOffset Now { get; } = now;
}

public sealed class FixedUserContext(Guid organizationId) : Application.Core.IUserContextAccessor
{
    public Guid OrganizationId { get; } = organizationId;
}
