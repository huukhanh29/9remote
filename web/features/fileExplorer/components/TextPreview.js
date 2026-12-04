"use client";

import MermaidViewer from "./MermaidViewer.js";
import MarkdownViewer from "./MarkdownViewer.js";
import XemBundleViewer from "./XemBundleViewer.js";

// Unified renderer for text files with a rendered preview (markdown, mermaid, xem bundle).
// HTML has no branch here: its rendered view is the remote browser pane.
export default function TextPreview({ kind, content, filePath, fileBus, reloadKey = 0 }) {
  if (kind === "mermaid") {
    return <MermaidViewer content={content} reloadKey={reloadKey} />;
  }
  if (kind === "markdown") {
    return <MarkdownViewer content={content} />;
  }
  if (kind === "xem") {
    return <XemBundleViewer content={content} filePath={filePath} fileBus={fileBus} />;
  }
  return null;
}
