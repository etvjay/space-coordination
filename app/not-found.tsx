import Link from "next/link";

export default function NotFound() {
  return (
    <div className="card">
      <h1>Not found</h1>
      <p className="muted">
        This resource does not exist or is not visible to the current caller.
      </p>
      <p>
        <Link href="/">Back to overview</Link>
      </p>
    </div>
  );
}
