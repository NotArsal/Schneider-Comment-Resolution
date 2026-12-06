import Link from 'next/link';

export default function NotFound() {
  return <><h1>Not found</h1><p>This record does not exist, or your role or projects do not include it. An administrator can add you to a project.</p><p><Link href="/">Go to the dashboard</Link></p></>;
}
