namespace Acme.Application.Core;

public interface ICommand;

public interface IClock
{
    DateTimeOffset Now { get; }
}

public interface IUserContextAccessor
{
    Guid OrganizationId { get; }
}

public abstract class CommandHandler<TCommand, TResult> where TCommand : ICommand
{
    public Task<TResult> Handle(TCommand command, CancellationToken ct) => HandleCommand(command, ct);

    protected abstract Task<TResult> HandleCommand(TCommand command, CancellationToken ct);
}
