import { ema } from './calc.xtr';
import { twice, greeting } from './flat';

(globalThis as any).result = { ema, twice, greeting };
