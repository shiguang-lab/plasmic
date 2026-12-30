package main

import (
	"context"
	"fmt"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func registerPrompts(server *mcp.Server) {
	server.AddPrompt(&mcp.Prompt{
		Name:        "inspect-current-page",
		Title:       "Inspect current page",
		Description: "Inspect the currently open Plasmic Desktop page, its structure, components, and data bindings without making edits.",
	}, func(_ context.Context, _ *mcp.GetPromptRequest) (*mcp.GetPromptResult, error) {
		return &mcp.GetPromptResult{
			Description: "Inspect the currently open Plasmic Desktop page.",
			Messages: []*mcp.PromptMessage{
				{
					Role: "user",
					Content: &mcp.TextContent{
						Text: "Use the plasmic-desktop MCP server to inspect my currently open design page. First call get_app_state to identify the active project and context, then read the current page structure and summarize its layout, registered components, states, and key issues. Do not make any edits.",
					},
				},
			},
		}, nil
	})

	server.AddPrompt(&mcp.Prompt{
		Name:        "export-selected",
		Title:       "Export selected layers",
		Description: "Export the currently selected Plasmic Desktop layer(s) or active artboard using export_design.",
		Arguments: []*mcp.PromptArgument{
			{
				Name:        "format",
				Description: "Output format: png, jpeg, webp, pdf, or svg (default: png).",
				Required:    false,
			},
			{
				Name:        "outputPath",
				Description: "Destination file path or directory for the exported asset(s).",
				Required:    false,
			},
		},
	}, func(_ context.Context, req *mcp.GetPromptRequest) (*mcp.GetPromptResult, error) {
		format := strings.TrimSpace(req.Params.Arguments["format"])
		if format == "" {
			format = "png"
		}
		outputPath := strings.TrimSpace(req.Params.Arguments["outputPath"])
		destination := "ask me for an output path if needed"
		if outputPath != "" {
			destination = fmt.Sprintf("save to %s", outputPath)
		}
		return &mcp.GetPromptResult{
			Description: "Export the selected layer(s) or active artboard.",
			Messages: []*mcp.PromptMessage{
				{
					Role: "user",
					Content: &mcp.TextContent{
						Text: fmt.Sprintf("Use the plasmic-desktop MCP server to inspect the current editor selection via get_app_state, then export the selected layer(s) (or the active artboard if nothing is selected) as %s using export_design (%s). Confirm the output file path(s) and dimensions after exporting.", format, destination),
					},
				},
			},
		}, nil
	})

	server.AddPrompt(&mcp.Prompt{
		Name:        "review-page",
		Title:       "Review current page",
		Description: "Take a preview snapshot of the active Plasmic Desktop page and review layout, spacing, component reuse, and overflow issues.",
	}, func(_ context.Context, _ *mcp.GetPromptRequest) (*mcp.GetPromptResult, error) {
		return &mcp.GetPromptResult{
			Description: "Review the active Plasmic Desktop page visually and structurally.",
			Messages: []*mcp.PromptMessage{
				{
					Role: "user",
					Content: &mcp.TextContent{
						Text: "Use the plasmic-desktop MCP server to review my currently open design page. Call get_app_state and capture a preview snapshot/screenshot of the active page, then report actionable findings covering layout alignment, overflow/clipping, text truncation, spacing consistency, and registered component reuse. Do not modify the design unless I ask.",
					},
				},
			},
		}, nil
	})
}
