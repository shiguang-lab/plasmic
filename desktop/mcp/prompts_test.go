package main

import (
	"context"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestPromptsRegisteredAndFormatted(t *testing.T) {
	ctx := context.Background()
	server := mcp.NewServer(&mcp.Implementation{Name: "plasmic-desktop", Version: "test"}, &mcp.ServerOptions{
		Capabilities: &mcp.ServerCapabilities{Prompts: &mcp.PromptCapabilities{}},
	})
	registerPrompts(server)

	serverTransport, clientTransport := mcp.NewInMemoryTransports()
	serverSession, err := server.Connect(ctx, serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer serverSession.Close()

	client := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "test"}, nil)
	clientSession, err := client.Connect(ctx, clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer clientSession.Close()

	list, err := clientSession.ListPrompts(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, prompt := range list.Prompts {
		got[prompt.Name] = true
	}
	for _, name := range []string{"inspect-current-page", "export-selected", "review-page"} {
		if !got[name] {
			t.Fatalf("missing prompt %q in %v", name, got)
		}
	}

	inspect, err := clientSession.GetPrompt(ctx, &mcp.GetPromptParams{Name: "inspect-current-page"})
	if err != nil {
		t.Fatal(err)
	}
	if len(inspect.Messages) != 1 || inspect.Messages[0].Role != "user" {
		t.Fatalf("unexpected inspect prompt messages: %+v", inspect.Messages)
	}

	exported, err := clientSession.GetPrompt(ctx, &mcp.GetPromptParams{
		Name:      "export-selected",
		Arguments: map[string]string{"format": "svg", "outputPath": "/tmp/icon.svg"},
	})
	if err != nil {
		t.Fatal(err)
	}
	text, ok := exported.Messages[0].Content.(*mcp.TextContent)
	if !ok || !strings.Contains(text.Text, "svg") || !strings.Contains(text.Text, "/tmp/icon.svg") {
		t.Fatalf("unexpected export prompt content: %+v", exported.Messages[0].Content)
	}

	defaultExport, err := clientSession.GetPrompt(ctx, &mcp.GetPromptParams{Name: "export-selected"})
	if err != nil {
		t.Fatal(err)
	}
	defaultText := defaultExport.Messages[0].Content.(*mcp.TextContent)
	if !strings.Contains(defaultText.Text, "png") {
		t.Fatalf("expected default png format in export prompt: %s", defaultText.Text)
	}
}
