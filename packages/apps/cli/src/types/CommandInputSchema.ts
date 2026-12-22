import type * as z from 'zod';

export type CommandInputSchema = z.ZodObject<{
  options: z.ZodObject<z.ZodRawShape>;
  arguments: z.ZodObject<z.ZodRawShape>;
}>;
