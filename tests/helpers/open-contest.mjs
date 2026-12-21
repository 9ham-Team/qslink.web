// Only the isolated browser fixture needs to create entries for moderation and judging.
import { mock } from 'node:test';
import registration from '../../server/lib/contest-registration.js';

mock.method(registration, 'isOpen', () => true);
