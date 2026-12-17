namespace Acme.Application.Catalog.Products.ArchiveProduct;

public sealed class ArchiveProductHandler
{
    public Task Handle(ArchiveProductCommand command, CancellationToken ct) => Task.CompletedTask;
}

public sealed record ArchiveProductCommand(Guid ProductId);
