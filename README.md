This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Razorpay server configuration

Copy `.env.example` to `.env.local` and replace the placeholders with server-side Razorpay test credentials. Do not prefix these variables with `NEXT_PUBLIC_` or commit real credentials.

Configure the Razorpay webhook URL as `/api/webhooks/razorpay` for `payment.captured`, `payment.failed`, and `payment.authorized` events. Use the webhook secret separately from the API key secret. The order and verification APIs derive prices from published course records; the browser must not provide the charge amount. Apply the Supabase migrations in order before using payment routes.

Published course Enrol buttons open `/checkout/[courseId]`. Successful checkout responses are verified server-side before `/checkout/success` displays a confirmed payment; that page polls the signed-in student's payment status while webhook confirmation is pending.

Run `npm run test:payments` for payment helper tests. Database integration cases run only when `SUPABASE_TEST_URL` is a local Supabase URL and `SUPABASE_TEST_SERVICE_ROLE_KEY` is configured.
