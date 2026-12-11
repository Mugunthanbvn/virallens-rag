// OWNER: backend agent. Stub so the app compiles.
import { Router, type NextFunction, type Request, type Response } from 'express';
export const authRouter = Router();
export async function loadSession(_req: Request, _res: Response, next: NextFunction) {
  next();
}
