// An error we expect, with the HTTP status to send back.
// Example: throw new AppError(404, "Product not found")
export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
