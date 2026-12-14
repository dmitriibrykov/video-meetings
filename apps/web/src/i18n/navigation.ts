import { createNavigation } from 'next-intl/navigation';
import routing from './routing';

// Kept out of `routing.ts`: `proxy.ts` imports `routing.ts`, and `createNavigation` pulls in
// the request config (`next/root-params`), which cannot be bundled into the proxy.
export const { Link, redirect, usePathname, useRouter } = createNavigation(routing);
