export function aiSessionControlError(code: string, message: string, statusCode = 400) {
  const error = new Error(message) as Error & { code: string; statusCode: number };
  error.code = code;
  error.statusCode = statusCode;
  return error;
}
