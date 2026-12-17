using Acme.Application.Core;
using Acme.Domain.Catalog.Aggregates;

namespace Acme.Application.Catalog.Products.ArchiveProduct;

public sealed record ArchiveProductCommand(ProductId ProductId) : ICommand;
