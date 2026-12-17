import { Router } from 'express';
import { asyncRoute } from '../../middleware/validate';
import { getHealth } from './health.controller';

export const healthRouter: Router = Router();

healthRouter.get('/health', asyncRoute(getHealth));
