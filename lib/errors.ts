export class AppError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
export const notFound = () => new AppError(404, 'Not found, or you are not a member of its project.');
export const forbidden = (what = 'do this') => new AppError(403, `Your role is not allowed to ${what}.`);
