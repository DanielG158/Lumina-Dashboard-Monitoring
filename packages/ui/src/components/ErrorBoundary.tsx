import { Component, type ReactNode } from "react";

/** A part of the page that fails to draw says so and can be retried; the rest of the dashboard keeps working. */
export class ErrorBoundary extends Component<{ what: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="panel crash" role="alert">
        <b>{this.props.what} could not be shown.</b>
        <div className="sub">{this.state.error.message}</div>
        <div className="row">
          <button className="btn sm" onClick={() => this.setState({ error: null })}>Try again</button>
          <button className="btn sm" onClick={() => window.location.reload()}>Reload the page</button>
        </div>
      </div>
    );
  }
}
