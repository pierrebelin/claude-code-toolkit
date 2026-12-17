namespace Acme.Domain.Core;

public abstract record EntityId<TEntityId>(Guid Value) where TEntityId : EntityId<TEntityId>;
