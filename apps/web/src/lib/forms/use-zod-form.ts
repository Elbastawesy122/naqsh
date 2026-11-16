'use client';

// Form helper (F4; spec §17 "React Hook Form with Zod"): one call wires a contract schema from
// @naqsh/contracts (or a form-specific schema) into react-hook-form, so client validation and the
// API contract never drift apart. The server still validates everything.
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm, type FieldValues, type UseFormProps, type UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';

import './zod-locale';

// Generic over the schema's input/output types (not the schema type itself): that is the shape
// zodResolver's Zod 4 overload can infer, so no type assertion is needed.
export function useZodForm<Input extends FieldValues, Output extends FieldValues>(
  schema: z.ZodType<Output, Input>,
  props: Omit<UseFormProps<Input, unknown, Output>, 'resolver'> = {},
): UseFormReturn<Input, unknown, Output> {
  return useForm<Input, unknown, Output>({
    mode: 'onTouched',
    ...props,
    resolver: zodResolver(schema),
  });
}
