import { Link } from 'react-router';

import { PageHeader } from './PageHeader.tsx';

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found">There is nothing at this address.</PageHeader>
      <Link to="/" className="text-sm font-medium text-teal-700 hover:underline">
        Back to the dashboard
      </Link>
    </>
  );
}
