import { z } from 'zod';

/** Se importa antes que nada que use zod: si no, prueba si puede compilar código y la política de contenido lo anota como infracción. */
z.config({ jitless: true });
