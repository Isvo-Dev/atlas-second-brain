import React from "react";

export class VisualErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected rendering error.",
    };
  }

  componentDidCatch() {
    // Error captured in component state; degraded gracefully without console spam.
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: "" });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: "" });
    if (typeof this.props.onRetry === "function") {
      this.props.onRetry();
    }
  };

  render() {
    if (this.state.hasError) {
      if (typeof this.props.fallback === "function") {
        return this.props.fallback({
          errorMessage: this.state.errorMessage,
          retry: this.handleRetry,
        });
      }
      return (
        <div className="atlas-vis" style={{ padding: 14, width: "100%" }}>
          <div className="av-error-box" role="alert">
            <div className="av-error-title">
              {this.props.title || "Unable to render visual view"}
            </div>
            <p className="av-error-detail">{this.state.errorMessage}</p>
            <button type="button" className="av-btn" onClick={this.handleRetry}>
              Retry
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default VisualErrorBoundary;
