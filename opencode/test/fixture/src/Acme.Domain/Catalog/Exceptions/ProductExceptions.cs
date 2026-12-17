using Acme.Domain.Catalog.Aggregates;
using Acme.Domain.Core.Exceptions.Base;

namespace Acme.Domain.Catalog.Exceptions;

public sealed class ProductNotFoundException(ProductId id) : NotFoundException($"Product {id.Value} not found");

public sealed class ProductNotPublishedException(ProductId id) : DomainException($"Product {id.Value} is not published");
