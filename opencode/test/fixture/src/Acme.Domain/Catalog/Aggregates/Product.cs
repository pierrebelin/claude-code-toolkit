namespace Acme.Domain.Catalog.Aggregates;

public sealed class Product
{
    public Guid Id { get; private set; }
    public bool IsArchived { get; private set; }

    public void Archive() => IsArchived = true;
}
