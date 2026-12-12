package com.orbitbot;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.orbitbot.service.DeepSeekAiService;

import com.sun.net.httpserver.HttpServer;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

class DeepSeekAiServiceTests {
    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void includesDocumentContextAndDoesNotDuplicateTheCurrentInstruction() throws Exception {
        AtomicReference<JsonNode> received = new AtomicReference<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/chat/completions", exchange -> {
            received.set(objectMapper.readTree(exchange.getRequestBody()));
            byte[] body = """
                    {"choices":[{"message":{"content":"{\\"answer\\":\\"Here is the edit.\\",\\"suggestedTitle\\":\\"Polished Project Notes\\",\\"changes\\":[{\\"kind\\":\\"content\\",\\"anchor\\":\\"draft\\",\\"replacement\\":\\"polished\\",\\"summary\\":\\"Improve tone\\"}]}"}}],
                     "usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}
                    """.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (var response = exchange.getResponseBody()) {
                response.write(body);
            }
        });
        server.start();
        try {
            DeepSeekAiService service = new DeepSeekAiService(
                    "test-key", "deepseek-chat",
                    "http://127.0.0.1:" + server.getAddress().getPort(), 10);
            String structure = "{\"document\":{\"type\":\"doc\",\"content\":[{\"type\":\"taskList\"}]}}";
            var request = service.prepare(
                    "Notes", "draft", structure, "draft", "selected", "Rewrite professionally",
                    List.of(new DeepSeekAiService.ConversationMessage("user", "What does this say?"),
                            new DeepSeekAiService.ConversationMessage("assistant", "It is a draft.")), 2048, false, true);
            DeepSeekAiService.AiResult result = service.respond(request);

            assertEquals("Here is the edit.", result.answer());
            assertEquals("Polished Project Notes", result.suggestedTitle());
            assertEquals(1, result.changes().size());
            assertEquals("content", result.changes().getFirst().kind());
            assertEquals("polished", result.changes().getFirst().replacement());
            assertEquals(100, result.usage().inputTokens());
            assertEquals(20, result.usage().outputTokens());
            assertEquals(120, result.usage().totalTokens());
            assertEquals(2048, received.get().path("max_tokens").asInt());

            JsonNode messages = received.get().path("messages");
            assertTrue(messages.get(1).path("content").asText().contains("draft"));
            assertTrue(messages.get(1).path("content").asText().contains(structure));
            assertTrue(messages.get(0).path("content").asText().contains("Markdown block syntax"));
            assertTrue(messages.get(0).path("content").asText().contains("set_task_checked"));
            assertTrue(messages.get(1).path("content").asText().contains("Automatic title generation requested: true"));
            assertEquals("Rewrite professionally", messages.get(messages.size() - 1).path("content").asText());
            long instructionCount = 0;
            for (JsonNode message : messages) {
                if (message.path("content").asText().equals("Rewrite professionally")) instructionCount++;
            }
            assertEquals(1, instructionCount);
            assertTrue(messages.get(1).path("content").asText().contains("draft"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void parsesOnlyAllowlistedStructuredOperations() throws Exception {
        AtomicReference<JsonNode> received = new AtomicReference<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/chat/completions", exchange -> {
            received.set(objectMapper.readTree(exchange.getRequestBody()));
            byte[] body = """
                    {"choices":[{"message":{"content":"{\\"answer\\":\\"I prepared the edit.\\",\\"operations\\":[{\\"action\\":\\"set_heading\\",\\"target\\":{\\"kind\\":\\"block\\",\\"blockId\\":\\"block-1\\"},\\"attributes\\":{\\"level\\":2},\\"content\\":\\"\\",\\"format\\":\\"markdown\\",\\"summary\\":\\"Create a section heading\\"}]}"}}],
                     "usage":{"prompt_tokens":12,"completion_tokens":9,"total_tokens":21}}
                    """.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (var response = exchange.getResponseBody()) {
                response.write(body);
            }
        });
        server.start();
        try {
            DeepSeekAiService service = new DeepSeekAiService(
                    "test-key", "deepseek-chat",
                    "http://127.0.0.1:" + server.getAddress().getPort(), 10);
            var request = service.prepare(
                    "Notes", "draft", "{\"blockId\":\"block-1\"}", "draft", "selected",
                    "Make this a heading", List.of(), 2048);
            DeepSeekAiService.AiResult result = service.respond(request);
            assertNull(result.suggestedTitle());
            assertEquals(1, result.operations().size());
            assertEquals("set_heading", result.operations().getFirst().action());
            assertEquals("block-1", result.operations().getFirst().target().path("blockId").asText());
            assertEquals(2, result.operations().getFirst().attributes().path("level").asInt());
        } finally {
            server.stop(0);
        }
    }

    @Test
    void rejectsRequestsWhenTheProviderIsNotConfigured() {
        DeepSeekAiService service = new DeepSeekAiService("", "deepseek-chat", "https://api.deepseek.com", 10);
        org.junit.jupiter.api.Assertions.assertThrows(
                DeepSeekAiService.AiUnavailableException.class,
                () -> service.prepare("Notes", "", null, null, "document", "Help me", List.of(), 2048));
    }
}
