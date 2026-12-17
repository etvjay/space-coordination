import { CreateGoalForm } from "@/components/CreateGoalForm";

export const dynamic = "force-dynamic";

export default function NewGoalPage() {
  return (
    <div>
      <h1>Create a Goal Space</h1>
      <p className="lede">
        A Goal Space is the shared objective boundary: statement, definition of done and
        acceptance criteria. Creating one is a real command against{" "}
        <code>POST /api/v1/goals</code>; in mock mode it is stored in memory and labelled
        simulated.
      </p>
      <CreateGoalForm />
    </div>
  );
}
