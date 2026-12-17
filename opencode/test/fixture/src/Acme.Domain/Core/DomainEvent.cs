namespace Acme.Domain.Core;

public interface IDomainEvent<out TEntityId>
{
    TEntityId Id { get; }
}

public abstract record DomainEvent<TEntityId>(TEntityId Id) : IDomainEvent<TEntityId>;
