'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import type { SessionResponse } from '@flowledger/contracts';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { api, ApiError, errorMessage } from '@/lib/api';
import { l, t, tx } from '@/lib/i18n/translate';

const schema = z.object({
  name: z.string().trim().min(2, l('Enter your name')),
  email: z.email(l('Enter a valid email')),
  password: z.string().min(10, l('Use at least 10 characters')),
  businessName: z.string().trim().min(2, l('Enter your shop or business name')),
  city: z.string().trim().max(80).optional(),
});
type Values = z.infer<typeof schema>;

export default function RegisterPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', email: '', password: '', businessName: '', city: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const session = await api<SessionResponse>('/auth/register', { method: 'POST', body: values, noRedirect: true });
      qc.setQueryData(['session'], session);
      router.replace('/');
    } catch (e) {
      if (e instanceof ApiError) {
        for (const [k, m] of Object.entries(e.fieldErrors)) form.setError(k as keyof Values, { message: m });
      }
      form.setError('root', { message: errorMessage(e) });
    }
  });

  const { errors, isSubmitting } = form.formState;
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">{t('Create your account')}</h1>
      <p className="mt-1 text-sm text-muted">{t('Set up your business ledger in under a minute.')}</p>
      <form onSubmit={onSubmit} className="mt-8 flex flex-col gap-4" noValidate>
        <Field id="name" label={t('Your name')} error={tx(errors.name?.message) || undefined}>
          <Input id="name" autoComplete="name" aria-invalid={!!errors.name} {...form.register('name')} />
        </Field>
        <Field id="businessName" label={t('Business name')} error={tx(errors.businessName?.message) || undefined}>
          <Input id="businessName" autoComplete="organization" placeholder={t('e.g. Sharma Kirana Store')} aria-invalid={!!errors.businessName} {...form.register('businessName')} />
        </Field>
        <Field id="city" label={t('City')} optional error={tx(errors.city?.message) || undefined}>
          <Input id="city" autoComplete="address-level2" {...form.register('city')} />
        </Field>
        <Field id="email" label={t('Email')} error={tx(errors.email?.message) || undefined}>
          <Input id="email" type="email" autoComplete="email" aria-invalid={!!errors.email} {...form.register('email')} />
        </Field>
        <Field id="password" label={t('Password')} hint={t('At least 10 characters.')} error={tx(errors.password?.message) || undefined}>
          <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...form.register('password')} />
        </Field>
        {errors.root ? (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {tx(errors.root.message)}
          </p>
        ) : null}
        <Button type="submit" size="lg" loading={isSubmitting}>
          {t('Create account')}
        </Button>
      </form>
      <p className="mt-6 text-sm text-muted">
        {t('Already have an account?')}{' '}
        <Link href="/login" className="font-medium text-navy-700 hover:underline">
          {t('Sign in')}
        </Link>
      </p>
    </>
  );
}
