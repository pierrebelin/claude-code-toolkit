namespace Acme.Domain.Core;

public abstract class AggregateRoot<TEntityId>
{
    private readonly List<IDomainEvent<TEntityId>> _events = [];

    protected AggregateRoot(TEntityId id) => Id = id;

    public TEntityId Id { get; }

    public IReadOnlyList<IDomainEvent<TEntityId>> Events => _events.AsReadOnly();

    protected void Raise(IDomainEvent<TEntityId> domainEvent) => _events.Add(domainEvent);

    public List<IDomainEvent<TEntityId>> PullEvents()
    {
        var events = _events.ToList();
        _events.Clear();
        return events;
    }
}
