namespace Acme.Domain.Core.Exceptions.Base;

public abstract class DomainException(string message) : Exception(message);

public abstract class NotFoundException(string message) : DomainException(message);

public abstract class ConflictException(string message) : DomainException(message);
