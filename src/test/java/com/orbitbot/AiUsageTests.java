package com.orbitbot;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.ActiveProfilesResolver;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import com.orbitbot.model.AppUser;
import com.orbitbot.model.AiDailyUsage.Subject;
import com.orbitbot.model.AiDailyUsage.SubjectType;
import com.orbitbot.exception.AiQuotaExceededException;
import com.orbitbot.repository.AppUserRepository;
import com.orbitbot.security.AppUserDetails;
import com.orbitbot.service.AiQuotaService;
import com.sun.net.httpserver.HttpServer;

import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = "spring.config.import=")
@AutoConfigureMockMvc
@ActiveProfiles(resolver = AiUsageTests.DatabaseProfile.class)
class AiUsageTests {
    private static final String DATABASE_URL = testSetting("DATABASE_URL",
            "jdbc:h2:mem:orbitbot-ai-tests;DB_CLOSE_DELAY=-1");
    private static final boolean POSTGRES = DATABASE_URL.startsWith("jdbc:postgresql:");
    private static final String SCHEMA = POSTGRES ? "ai_test_" + UUID.randomUUID().toString().replace("-", "") : "PUBLIC";
    private static final String FIRST_IP = "192.0.2.10";
    private static final String SECOND_IP = "192.0.2.11";
    private static final String CONTENT = """
            "choices":[{"message":{"content":"{\\"answer\\":\\"An answer.\\",\\"changes\\":[]}"}}]
            """;
    private static final String SUCCESS = "{" + CONTENT + """
            ,"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}
            """;
    private static final AtomicInteger PROVIDER_CALLS = new AtomicInteger();
    private static final AtomicReference<String> PROVIDER_REQUEST = new AtomicReference<>();
    private static volatile Reply reply;
    private static final HttpServer PROVIDER = startProvider();
    private static final ObjectMapper JSON = new ObjectMapper();

    @Autowired private MockMvc mvc;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private AppUserRepository users;
    @Autowired private AiQuotaService quotas;

    @DynamicPropertySource
    static void settings(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> DATABASE_URL);
        registry.add("spring.datasource.username", () -> testSetting("DATABASE_USERNAME", "sa"));
        registry.add("spring.datasource.password", () -> testSetting("DATABASE_PASSWORD", ""));
        registry.add("DATABASE_SCHEMA", () -> SCHEMA);
        registry.add("spring.autoconfigure.exclude",
                () -> "org.springframework.boot.session.jdbc.autoconfigure.JdbcSessionAutoConfiguration");
        registry.add("DEEPSEEK_API_KEY", () -> "test-key");
        registry.add("DEEPSEEK_BASE_URL", () -> "http://127.0.0.1:" + PROVIDER.getAddress().getPort());
        registry.add("DEEPSEEK_TIMEOUT_SECONDS", () -> "5");
        registry.add("AI_QUOTA_DAILY_BUDGET_USD", () -> "0.030");
    }

    @BeforeEach
    void resetQuota() {
        jdbc.update("DELETE FROM " + SCHEMA + ".ai_usage_logs");
        jdbc.update("DELETE FROM " + SCHEMA + ".ai_daily_usage");
        PROVIDER_CALLS.set(0);
        PROVIDER_REQUEST.set(null);
        reply = new Reply(200, SUCCESS, null, null);
    }

    @AfterAll
    static void stopProvider() {
        PROVIDER.stop(0);
    }

    @Test
    void enforcesDocumentOwnershipAndReturnsSettledUsage() throws Exception {
        TestDocument note = createDocument("Private context");
        TestDocument unrelated = createDocument("Another guest");
        ask(new TestDocument(unrelated.session(), note.id()), FIRST_IP, UUID.randomUUID())
                .andExpect(status().isNotFound());
        assertThat(PROVIDER_CALLS.get()).isZero();

        mvc.perform(get("/api/ai/usage").session(note.session()).with(request -> {
                    request.setRemoteAddr(FIRST_IP);
                    return request;
                }))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.plan").value("guest"))
                .andExpect(jsonPath("$.remainingRequests").value(5))
                .andExpect(jsonPath("$.remainingTokens").value(20_000))
                .andExpect(jsonPath("$.resetsAt").value(OffsetDateTime.now(ZoneOffset.UTC).toLocalDate()
                        .plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC).toString()));

        AppUser account = users.save(new AppUser("Writer", "ai-writer@example.test", "unused", "#617459"));
        mvc.perform(get("/api/ai/usage").with(user(new AppUserDetails(account))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.plan").value("registered"))
                .andExpect(jsonPath("$.remainingRequests").value(30))
                .andExpect(jsonPath("$.remainingTokens").value(100_000));

        UUID key = UUID.randomUUID();
        ask(note, FIRST_IP, key).andExpect(status().isOk())
                .andExpect(jsonPath("$.answer").value("An answer."))
                .andExpect(jsonPath("$.usage.remainingRequests").value(4))
                .andExpect(jsonPath("$.usage.remainingTokens").value(19_880));
        assertThat(logValue(key, "status", String.class)).isEqualTo("SUCCESS");
        assertThat(logValue(key, "input_tokens", Integer.class)).isEqualTo(100);
        assertThat(logValue(key, "output_tokens", Integer.class)).isEqualTo(20);
        assertThat(logValue(key, "guest_ip_id", String.class)).matches("[0-9a-f]{64}");
        assertThat(globalReserved()).isZero();
    }

    @Test
    void simultaneousRequestsCannotBypassConcurrencyIdempotencyOrGlobalBudget() throws Exception {
        TestDocument note = createDocument("a".repeat(4_800));
        TestDocument sameAccountNote = createDocument(note.session(), "Same guest");
        TestDocument anotherGuest = createDocument("Other guest");
        UUID key = UUID.randomUUID();
        var reachedProvider = new CountDownLatch(1);
        var releaseProvider = new CountDownLatch(1);
        reply = new Reply(200, SUCCESS, reachedProvider, releaseProvider);
        try (var caller = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = caller.submit(() -> ask(note, FIRST_IP, key));
            try {
                assertThat(reachedProvider.await(3, TimeUnit.SECONDS)).isTrue();
                assertThat(logValue(key, "status", String.class)).isEqualTo("RESERVED");
                assertThat(globalReserved()).isPositive();
                ask(note, FIRST_IP, key).andExpect(status().isConflict())
                        .andExpect(jsonPath("$.code").value("DUPLICATE_REQUEST"));
                ask(sameAccountNote, SECOND_IP, UUID.randomUUID()).andExpect(status().isTooManyRequests())
                        .andExpect(jsonPath("$.code").value("CONCURRENCY_LIMIT"));
                ask(anotherGuest, FIRST_IP, UUID.randomUUID()).andExpect(status().isTooManyRequests())
                        .andExpect(jsonPath("$.code").value("CONCURRENCY_LIMIT"));
                ask(anotherGuest, SECOND_IP, UUID.randomUUID()).andExpect(status().isTooManyRequests())
                        .andExpect(jsonPath("$.code").value("GLOBAL_BUDGET"));
                assertThat(PROVIDER_CALLS.get()).isEqualTo(1);
            } finally {
                releaseProvider.countDown();
            }
            first.get(5, TimeUnit.SECONDS).andExpect(status().isOk());
        }
        ask(note, FIRST_IP, key).andExpect(status().isConflict());
        ask(anotherGuest, SECOND_IP, UUID.randomUUID()).andExpect(status().isOk());
        assertThat(PROVIDER_CALLS.get()).isEqualTo(2);
    }

    @Test
    void selectedActionRejectsAReplacementForAContinuationOrReply() throws Exception {
        TestDocument note = createDocument("A draft");
        var upstream = JSON.readTree(SUCCESS).deepCopy();
        var message = (tools.jackson.databind.node.ObjectNode) upstream.at("/choices/0/message");
        message.put("content", """
                {"answer":"Here is an edit.","operations":[{"action":"replace_text","target":{"kind":"selection"},"content":"A revised draft"}]}
                """);
        reply = new Reply(200, upstream.toString(), null, null);

        var request = JSON.createObjectNode().put("instruction", "Help with this passage.")
                .put("scope", "selected").put("selectedText", "A draft").put("revision", 1);
        for (String intent : List.of("continue", "reply")) {
            request.put("intent", intent);
            mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                            .contentType("application/json").content(request.toString()))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.operations").isEmpty())
                    .andExpect(jsonPath("$.intentMismatch").value(true));
            assertThat(PROVIDER_REQUEST.get()).contains("Selected assistant action:")
                    .contains("continue".equals(intent) ? "Preserve all existing text" : "Return an empty operations array");
        }
    }

    @Test
    void anAnswerRetainsItsSourceRevisionWhenTheNoteChangesDuringGeneration() throws Exception {
        TestDocument note = createDocument("Original content");
        var reachedProvider = new CountDownLatch(1);
        var releaseProvider = new CountDownLatch(1);
        reply = new Reply(200, SUCCESS, reachedProvider, releaseProvider);

        try (var caller = Executors.newVirtualThreadPerTaskExecutor()) {
            var answer = caller.submit(() -> ask(note, FIRST_IP, UUID.randomUUID()));
            try {
                assertThat(reachedProvider.await(3, TimeUnit.SECONDS)).isTrue();
                mvc.perform(put("/api/documents/{id}", note.id()).session(note.session()).with(csrf())
                                .contentType("application/json").content("""
                                        {"title":"Note","content":"New content","revision":1}
                                        """))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.revision").value(2));
            } finally {
                releaseProvider.countDown();
            }
            answer.get(5, TimeUnit.SECONDS).andExpect(status().isOk())
                    .andExpect(jsonPath("$.revision").value(1))
                    .andExpect(jsonPath("$.answer").value("An answer."));
        }
    }

    @Test
    void appliesRollingAndDailyIpLimitsAcrossGuestSessions() throws Exception {
        for (int i = 0; i < 2; i++) {
            ask(createDocument("Guest note"), FIRST_IP, UUID.randomUUID()).andExpect(status().isOk());
        }
        ask(createDocument("Fresh guest"), FIRST_IP, UUID.randomUUID())
                .andExpect(status().isTooManyRequests()).andExpect(header().exists("Retry-After"))
                .andExpect(jsonPath("$.code").value("RATE_LIMIT"));

        for (int i = 0; i < 3; i++) {
            jdbc.update("UPDATE " + SCHEMA + ".ai_usage_logs SET created_at = ?",
                    OffsetDateTime.now(ZoneOffset.UTC).minusMinutes(2));
            ask(createDocument("Guest note"), FIRST_IP, UUID.randomUUID()).andExpect(status().isOk());
        }
        ask(createDocument("Fresh guest"), FIRST_IP, UUID.randomUUID())
                .andExpect(status().isTooManyRequests()).andExpect(jsonPath("$.code").value("DAILY_REQUEST_LIMIT"));
        assertThat(PROVIDER_CALLS.get()).isEqualTo(5);

        jdbc.update("UPDATE " + SCHEMA + ".ai_daily_usage SET usage_date = ?",
                OffsetDateTime.now(ZoneOffset.UTC).toLocalDate().minusDays(1));
        jdbc.update("UPDATE " + SCHEMA + ".ai_usage_logs SET created_at = ?",
                OffsetDateTime.now(ZoneOffset.UTC).minusMinutes(2));
        ask(createDocument("New UTC day"), FIRST_IP, UUID.randomUUID()).andExpect(status().isOk())
                .andExpect(jsonPath("$.usage.remainingRequests").value(4));
    }

    @Test
    void reservesGlobalBudgetAtomicallyWhenDifferentAccountsStartTogether() throws Exception {
        var start = new CountDownLatch(1);
        try (var callers = Executors.newVirtualThreadPerTaskExecutor()) {
            var attempts = java.util.stream.IntStream.range(0, 8).mapToObj(index -> callers.submit(() -> {
                start.await();
                try {
                    quotas.reserve(new Subject(SubjectType.ACCOUNT, "racing-account-" + index),
                            null, UUID.randomUUID(), "note", "test-model", 2_000);
                    return true;
                } catch (AiQuotaExceededException exception) {
                    assertThat(exception.reason()).isEqualTo(AiQuotaExceededException.Reason.GLOBAL_BUDGET);
                    return false;
                }
            })).toList();
            start.countDown();
            int accepted = 0;
            for (var attempt : attempts) {
                if (attempt.get(5, TimeUnit.SECONDS)) accepted++;
            }
            assertThat(accepted).isEqualTo(2);
            assertThat(globalReserved()).isEqualTo(2 * (2_000 + 2_048L));
        }
    }

    @Test
    void retainsUnknownUsageAndRefundsOnlyKnownRejections() throws Exception {
        TestDocument note = createDocument("A note");
        UUID rejected = UUID.randomUUID();
        reply = new Reply(429, "{}", null, null);
        ask(note, FIRST_IP, rejected).andExpect(status().isServiceUnavailable());
        assertThat(logValue(rejected, "status", String.class)).isEqualTo("FAILED");
        assertThat(globalReserved()).isZero();

        UUID unknown = UUID.randomUUID();
        reply = new Reply(200, "{" + CONTENT + ",\"usage\":{\"prompt_tokens\":100}}", null, null);
        ask(note, FIRST_IP, unknown).andExpect(status().isOk());
        assertThat(logValue(unknown, "status", String.class)).isEqualTo("UNKNOWN");
        assertThat(logValue(unknown, "input_tokens", Integer.class)).isNull();
        assertThat(logValue(unknown, "active_until", OffsetDateTime.class)).isNull();
        assertThat(globalReserved()).isEqualTo(logValue(unknown, "reserved_tokens", Integer.class).longValue());

        UUID badAnswer = UUID.randomUUID();
        reply = new Reply(200, SUCCESS.replace("message", "missing"), null, null);
        ask(createDocument("Other note"), SECOND_IP, badAnswer).andExpect(status().isServiceUnavailable());
        assertThat(logValue(badAnswer, "status", String.class)).isEqualTo("FAILED");
        assertThat(logValue(badAnswer, "output_tokens", Integer.class)).isEqualTo(20);
    }

    @Test
    void timeoutHoldsQuotaWhileReconciliationReleasesTheActiveSlot() throws Exception {
        TestDocument note = createDocument("A note");
        UUID key = UUID.randomUUID();
        var releaseProvider = new CountDownLatch(1);
        reply = new Reply(200, SUCCESS, null, releaseProvider);
        try {
            ask(note, FIRST_IP, key).andExpect(status().isServiceUnavailable())
                    .andExpect(jsonPath("$.message").value("The AI request timed out. Try again."));
        } finally {
            releaseProvider.countDown();
        }
        assertThat(logValue(key, "status", String.class)).isEqualTo("UNKNOWN");
        long reserved = globalReserved();
        assertThat(reserved).isPositive();
        ask(note, FIRST_IP, UUID.randomUUID()).andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("CONCURRENCY_LIMIT"));

        jdbc.update("UPDATE " + SCHEMA + ".ai_usage_logs SET status = 'RESERVED', active_until = ? WHERE request_id = ?",
                OffsetDateTime.now(ZoneOffset.UTC).minusMinutes(1), key);
        quotas.reconcileStaleReservations();
        assertThat(logValue(key, "status", String.class)).isEqualTo("UNKNOWN");
        assertThat(logValue(key, "active_until", OffsetDateTime.class)).isNull();
        assertThat(globalReserved()).isEqualTo(reserved);

        reply = new Reply(200, SUCCESS, null, null);
        ask(note, FIRST_IP, UUID.randomUUID()).andExpect(status().isOk())
                .andExpect(jsonPath("$.usage.remainingTokens").value(20_000 - reserved - 120));
    }

    @Test
    void rejectsOversizedInputBeforeCallingProvider() throws Exception {
        String selection = "प".repeat(6_000);
        TestDocument note = createDocument(selection);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(JSON.createObjectNode()
                                .put("instruction", "Help me.").put("revision", 1)
                                .put("scope", "selected").put("selectedText", selection).toString()))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("INPUT_TOO_LARGE"));
        assertThat(PROVIDER_CALLS.get()).isZero();
    }

    @Test
    void selectionUsesOnlyItsExcerptUnlessDocumentContextIsEnabled() throws Exception {
        TestDocument note = createDocument("Selected excerpt\nUnrelated private paragraph");
        var payload = JSON.createObjectNode().put("instruction", "Explain this.").put("revision", 1)
                .put("scope", "selected").put("selectedText", "Selected excerpt")
                .put("structure", "Unrelated private structure");
        payload.putArray("conversation").addObject().put("role", "user")
                .put("content", "Unrelated previous message");
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(payload.toString()))
                .andExpect(status().isOk());
        assertThat(PROVIDER_REQUEST.get()).contains("Selected excerpt").doesNotContain("Unrelated");

        payload.put("includeDocumentContext", true);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(payload.toString()))
                .andExpect(status().isOk());
        assertThat(PROVIDER_REQUEST.get()).contains("Unrelated private paragraph",
                "Unrelated private structure", "Unrelated previous message");
    }

    @Test
    void conversationOptInIsIndependentOfDocumentContext() throws Exception {
        TestDocument note = createDocument("Selected excerpt\nUnrelated private paragraph");
        var payload = JSON.createObjectNode().put("instruction", "Explain this.").put("revision", 1)
                .put("scope", "selected").put("selectedText", "Selected excerpt")
                .put("structure", "Unrelated private structure")
                .put("includeDocumentContext", true).put("includeConversation", false);
        payload.putArray("conversation").addObject().put("role", "user")
                .put("content", "Unrelated previous message");
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(payload.toString()))
                .andExpect(status().isOk());
        assertThat(PROVIDER_REQUEST.get()).contains("Unrelated private paragraph")
                .doesNotContain("Unrelated previous message");

        payload.put("includeDocumentContext", false).put("includeConversation", true);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(payload.toString()))
                .andExpect(status().isOk());
        assertThat(PROVIDER_REQUEST.get()).contains("Selected excerpt", "Unrelated previous message")
                .doesNotContain("Unrelated private paragraph", "Unrelated private structure");
    }

    @Test
    void longDocumentsSendRelevantSectionsAndReturnKnownCitations() throws Exception {
        String filler = "Unrelated notes. ".repeat(4000);
        var input = JSON.createObjectNode().put("title", "Project log")
                .put("content", "<h2>Introduction</h2><p>" + filler
                        + "</p><h2>Launch budget</h2><p>The allocation is 75 credits.</p>");
        var blocks = input.putObject("contentJson").put("type", "doc").putArray("content");
        for (var section : List.of(List.of("Introduction", "intro", filler),
                List.of("Launch budget", "budget", "The allocation is 75 credits."))) {
            var heading = blocks.addObject().put("type", "heading");
            heading.putObject("attrs").put("blockId", section.get(1)).put("level", 2);
            heading.putArray("content").addObject().put("type", "text").put("text", section.get(0));
            var paragraph = blocks.addObject().put("type", "paragraph");
            paragraph.putObject("attrs").put("blockId", section.get(1) + "-passage");
            paragraph.putArray("content").addObject().put("type", "text").put("text", section.get(2));
        }
        var session = new MockHttpSession();
        var created = mvc.perform(post("/api/documents").session(session).with(csrf())
                        .contentType("application/json").content(input.toString()))
                .andExpect(status().isCreated()).andReturn().getResponse();
        String id = JSON.readTree(created.getContentAsString()).path("id").stringValue();
        var upstream = JSON.readTree(SUCCESS).deepCopy();
        var message = (tools.jackson.databind.node.ObjectNode) upstream.at("/choices/0/message");
        message.put("content", """
                {"answer":"The allocation is 75 credits.","operations":[],"sources":["S2","S99"]}
                """);
        reply = new Reply(200, upstream.toString(), null, null);

        mvc.perform(post("/api/documents/{id}/ai", id).session(session).with(csrf())
                        .contentType("application/json").content("""
                                {"instruction":"What is the launch budget?","scope":"document","revision":1}
                                """))
                .andExpect(status().isOk()).andExpect(jsonPath("$.limitedContext").value(true))
                .andExpect(jsonPath("$.sources.length()").value(1))
                .andExpect(jsonPath("$.sources[0].blockId").value("budget-passage"))
                .andExpect(jsonPath("$.sources[0].quote").value("The allocation is 75 credits."))
                .andExpect(jsonPath("$.sectionsUsed[1]").value("Launch budget"));
        assertThat(PROVIDER_REQUEST.get()).contains("[S2] Launch budget", "The allocation is 75 credits.")
                .doesNotContain(filler);
    }

    @Test
    void streamsAnAnswerBeforeTheValidatedBatchAndSettlesFinalUsage() throws Exception {
        UUID key = UUID.randomUUID();
        TestDocument note = createDocument("A draft");
        var delta = JSON.createObjectNode();
        delta.putArray("choices").addObject().putObject("delta").put("content", "{\"answer\":\"Here is");
        var finish = JSON.createObjectNode();
        finish.putArray("choices").addObject().putObject("delta")
                .put("content", """
                         the answer.","operations":[{"action":"replace_text","target":{"kind":"selection"},"content":"A clearer draft"}]}
                        """);
        String upstream = "data: " + delta + "\n\ndata: " + finish + """


                data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120}}

                data: [DONE]

                """;
        reply = new Reply(200, upstream, null, null, "text/event-stream");
        var response = mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .header("X-OrbitBot-Stream", "true").header("Idempotency-Key", key.toString())
                        .contentType("application/json")
                        .content("""
                                {"instruction":"Help me.","revision":1,"scope":"selected","selectedText":"A draft"}
                                """))
                .andExpect(request().asyncStarted()).andReturn();
        String[] lines = mvc.perform(asyncDispatch(response)).andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "application/x-ndjson"))
                .andReturn().getResponse().getContentAsString().split("\n");
        assertThat(JSON.readTree(lines[0]).path("type").asText()).isEqualTo("started");
        assertThat(JSON.readTree(lines[1]).path("data").asText()).isEqualTo("Here is");
        var result = JSON.readTree(lines[lines.length - 1]);
        assertThat(result.path("type").asText()).isEqualTo("result");
        assertThat(result.at("/data/answer").asText()).isEqualTo("Here is the answer.");
        assertThat(result.at("/data/operations/0/action").asText()).isEqualTo("replace_text");
        assertThat(result.at("/data/operations/0/attributes").isObject()).isTrue();
        assertThat(result.at("/data/operations/0/attributes").isEmpty()).isTrue();
        assertThat(result.at("/data/operations/0/content").asText()).isEqualTo("A clearer draft");
        assertThat(result.at("/data/usage/remainingTokens").asInt()).isEqualTo(19_880);
        assertThat(logValue(key, "status", String.class)).isEqualTo("SUCCESS");
        assertThat(globalReserved()).isZero();
    }

    @Test
    void workspaceReviewChecksRevisionsOwnershipAndTaskStateBeforeAnswering() throws Exception {
        var note = createDocument("""
                <ul data-type="taskList"><li data-type="taskItem" data-checked="false" data-due="2026-12-20" data-priority="High"><p>Publish notes</p></li></ul>
                """);
        var reference = createDocument(note.session(), """
                <ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Review draft</p></li></ul>
                """);
        createDocument(note.session(), "Unselected material");
        var other = createDocument("Another guest");
        var body = JSON.createObjectNode().put("instruction", "Find open tasks")
                .put("scope", "document").put("intent", "reply").put("revision", 1);
        body.putObject("workspaceReferences").put(other.id(), 1);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                .contentType("application/json").content(body.toString())).andExpect(status().isNotFound());
        body.putObject("workspaceReferences").put(reference.id(), 2);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                .contentType("application/json").content(body.toString())).andExpect(status().isConflict());
        assertThat(PROVIDER_CALLS.get()).isZero();
        body.putObject("workspaceReferences").put(reference.id(), 1);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                .contentType("application/json").content(body.toString())).andExpect(status().isOk())
                .andExpect(jsonPath("$.operations.length()").value(0)).andExpect(jsonPath("$.changes.length()").value(0));
        assertThat(PROVIDER_REQUEST.get()).contains("[Open task, due 2026-12-20, priority High] Publish notes",
                "[Completed] Review draft").doesNotContain("Unselected material", "Another guest");
    }

    @Test
    void referencesAreOwnedBoundedAndReadOnlyDuringReview() throws Exception {
        var note = createDocument("We is ready.");
        var other = createDocument("Private guest data");
        var reference = createDocument(note.session(), "Launch on Monday. " + "extra ".repeat(400) + "End marker");
        var body = JSON.createObjectNode().put("instruction", "Review grammar")
                .put("scope", "document").put("intent", "review").put("revision", 1)
                .put("writingStyle", "Short sentences").put("styleSample", "Hello again.");
        body.putArray("referenceIds").add(other.id());
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                .contentType("application/json").content(body.toString())).andExpect(status().isNotFound());
        assertThat(PROVIDER_CALLS.get()).isZero();

        body.putArray("referenceIds").add(reference.id());
        var upstream = JSON.readTree(SUCCESS).deepCopy();
        var message = (tools.jackson.databind.node.ObjectNode) upstream.at("/choices/0/message");
        message.put("content", """
                {"answer":"One grammar issue","changes":[
                  {"anchor":"We is ready.","replacement":"We are ready.","summary":"Grammar - agreement"},
                  {"anchor":"Launch on Monday.","replacement":"Cancel","summary":"Clarity - change"}]}
                """);
        reply = new Reply(200, upstream.toString(), null, null);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(body.toString()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.changes.length()").value(1))
                .andExpect(jsonPath("$.changes[0].replacement").value("We are ready."));
        assertThat(PROVIDER_REQUEST.get()).contains("Launch on Monday.", "Short sentences", "Hello again.",
                "Inconsistency").doesNotContain("End marker", "Private guest data");
    }

    @Test
    void autocompleteUsesOnlyTheExcerptAndHasItsOwnLimit() throws Exception {
        var note = createDocument("Unrelated secret. Current passage.");
        var body = JSON.createObjectNode().put("instruction", "Continue")
                .put("scope", "selected").put("selectedText", "Current passage.")
                .put("intent", "autocomplete").put("revision", 1);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(body.toString()))
                .andExpect(status().isOk()).andExpect(jsonPath("$.usage.remainingCompletions").value(0))
                .andExpect(jsonPath("$.usage.remainingRequests").value(4));
        assertThat(PROVIDER_REQUEST.get()).contains("Current passage.").doesNotContain("Unrelated secret");
        assertThat(JSON.readTree(PROVIDER_REQUEST.get()).path("max_tokens").asInt()).isEqualTo(96);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(body.toString()))
                .andExpect(status().isTooManyRequests());
        body.put("includeDocumentContext", true);
        mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                        .contentType("application/json").content(body.toString()))
                .andExpect(status().isBadRequest());
        assertThat(PROVIDER_CALLS.get()).isEqualTo(1);
        ask(note, FIRST_IP, UUID.randomUUID()).andExpect(status().isOk());
    }

    private TestDocument createDocument(String text) throws Exception {
        return createDocument(new MockHttpSession(), text);
    }

    private TestDocument createDocument(MockHttpSession session, String text) throws Exception {
        var response = mvc.perform(post("/api/documents").session(session).with(csrf())
                        .contentType("application/json")
                        .content(JSON.createObjectNode().put("title", "Note").put("content", text).toString()))
                .andExpect(status().isCreated()).andReturn().getResponse();
        return new TestDocument(session, JSON.readTree(response.getContentAsString()).path("id").asText());
    }

    private ResultActions ask(TestDocument note, String address, UUID key) throws Exception {
        return mvc.perform(post("/api/documents/{id}/ai", note.id()).session(note.session()).with(csrf())
                .with(request -> {
                    request.setRemoteAddr(address);
                    return request;
                })
                .header("Idempotency-Key", key.toString())
                .header("X-Forwarded-For", "192.0.2." + (10 + (key.hashCode() & 63)))
                .contentType("application/json")
                .content("""
                        {"instruction":"Help me edit this note.","scope":"document","revision":1}
                        """));
    }

    private long globalReserved() {
        return jdbc.queryForObject("SELECT tokens_reserved FROM " + SCHEMA
                + ".ai_daily_usage WHERE subject_type = 'GLOBAL'", Long.class);
    }

    private <T> T logValue(UUID key, String column, Class<T> type) {
        return jdbc.queryForObject("SELECT " + column + " FROM " + SCHEMA + ".ai_usage_logs WHERE request_id = ?",
                type, key);
    }

    private static HttpServer startProvider() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/chat/completions", exchange -> {
                try (exchange) {
                    PROVIDER_REQUEST.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                    PROVIDER_CALLS.incrementAndGet();
                    Reply response = reply;
                    if (response.entered() != null) response.entered().countDown();
                    if (response.release() != null) {
                        try {
                            if (!response.release().await(12, TimeUnit.SECONDS)) return;
                        } catch (InterruptedException exception) {
                            Thread.currentThread().interrupt();
                            return;
                        }
                    }
                    byte[] body = response.body().getBytes(StandardCharsets.UTF_8);
                    exchange.getResponseHeaders().set("Content-Type", response.contentType());
                    exchange.sendResponseHeaders(response.status(), body.length);
                    exchange.getResponseBody().write(body);
                }
            });
            server.start();
            return server;
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    private static String testSetting(String name, String fallback) {
        return System.getenv().getOrDefault("ORBITBOT_TEST_" + name,
                System.getenv().getOrDefault("SQUAREONE_TEST_" + name, fallback));
    }

    static class DatabaseProfile implements ActiveProfilesResolver {
        @Override
        public String[] resolve(Class<?> testClass) {
            return new String[] { POSTGRES ? "production" : "h2-test" };
        }
    }

    private record Reply(int status, String body, CountDownLatch entered, CountDownLatch release, String contentType) {
        private Reply(int status, String body, CountDownLatch entered, CountDownLatch release) {
            this(status, body, entered, release, "application/json");
        }
    }
    private record TestDocument(MockHttpSession session, String id) {}
}
