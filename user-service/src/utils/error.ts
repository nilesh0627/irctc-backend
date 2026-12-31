type codeType = 400 | 401 | 403 | 404 | 409 | 429 | 500;
type idType =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INTERNAL_SERVER_ERROR"
  | "TOO_MANY_REQUESTS";

class AppError extends Error {
  public statusCode: codeType;
  public id: idType;
  constructor(
    message: string,
    statusCode: codeType,
    id: idType,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.statusCode = statusCode;
    this.id = id;

    this.name = this.constructor.name;

    Error.captureStackTrace(this, this.constructor); // a .stack property on this object is there by default, this line customises that stack trace so from where to where trace should be there
  }
}

class BadRequestError extends AppError {
  constructor(message: string) {
    super(message, 400, "BAD_REQUEST");
  }
}

class UnauthorizedError extends AppError {
  constructor(message: string) {
    super(message, 401, "UNAUTHORIZED");
  }
}

class ForbiddenError extends AppError {
  constructor(message: string) {
    super(message, 403, "FORBIDDEN");
  }
}
class NotFoundError extends AppError {
  constructor(message: string) {
    super(message, 404, "NOT_FOUND");
  }
}
class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, "CONFLICT");
  }
}
class InternalServerError extends AppError {
  constructor(message: string, cause?: unknown) {
    super(message, 500, "INTERNAL_SERVER_ERROR", cause);
  }
}

class TooManyApiRequests extends AppError {
  constructor(message: string, cause?: unknown) {
    super(message, 429, "TOO_MANY_REQUESTS", cause);
  }
}

export {
  AppError,
  BadRequestError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  InternalServerError,
  TooManyApiRequests,
};
