/**
 * Kumbaya web app — team management UI.
 *
 * This is the minimal placeholder. The full UI will include:
 * - Team creation wizard (select lead, add specialists)
 * - Real-time agent communication viewer (the back-and-forth)
 * - Task board showing decomposition and progress
 * - Routing decisions with confidence scores
 */

export function App() {
  return (
    <div style={{ fontFamily: "system-ui", padding: "2rem", maxWidth: "800px", margin: "0 auto" }}>
      <h1>kumbaya</h1>
      <p style={{ color: "#666", fontSize: "1.1rem" }}>
        Multi-agent orchestration for AI coding teams
      </p>
      <div style={{ marginTop: "2rem", padding: "1.5rem", background: "#f5f5f5", borderRadius: "8px" }}>
        <h2 style={{ margin: "0 0 1rem" }}>Coming Soon</h2>
        <ul style={{ lineHeight: 2 }}>
          <li>Create teams with a lead agent (PM/Tech Lead) and specialists</li>
          <li>Watch agents communicate back-and-forth in real-time</li>
          <li>See intelligent routing decisions (which harness + model for each task)</li>
          <li>Track task decomposition, assignment, and completion</li>
          <li>Support for Claude Code and Codex harnesses</li>
        </ul>
      </div>
    </div>
  );
}
