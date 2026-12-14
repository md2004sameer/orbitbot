package com.orbitbot.controller;

import java.io.IOException;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.springframework.web.bind.annotation.RequestParam;
import com.orbitbot.model.DocumentVersion;

import jakarta.servlet.http.HttpSession;

import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import com.orbitbot.model.Document;
import com.orbitbot.dto.AiUsageResponse;
import com.orbitbot.exception.AiQuotaExceededException;
import com.orbitbot.security.AppUserDetails;
import com.orbitbot.security.GuestSessionService;
import com.orbitbot.service.DocumentOwner;
import com.orbitbot.service.DocumentAiContext;
import com.orbitbot.service.DocumentExportService;
import com.orbitbot.service.DocumentService;
import com.orbitbot.service.DeepSeekAiService;
import com.orbitbot.service.AiUsageService;
import com.orbitbot.util.DocumentContentText;
import com.orbitbot.service.WhatsAppShareService;

import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/documents")
public class DocumentController {

    private final DocumentService documentService;
    private final DocumentExportService documentExportService;
    private final WhatsAppShareService whatsAppShareService;
    private final GuestSessionService guestSessionService;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;
    private final AiUsageService aiService;
    private final ObjectMapper objectMapper;

    public DocumentController(
            DocumentService documentService,
            DocumentExportService documentExportService,
            WhatsAppShareService whatsAppShareService,
            GuestSessionService guestSessionService,
            org.springframework.jdbc.core.JdbcTemplate jdbc,
            AiUsageService aiService,
            ObjectMapper objectMapper) {
        this.documentService = documentService;
        this.documentExportService = documentExportService;
        this.whatsAppShareService = whatsAppShareService;
        this.guestSessionService = guestSessionService;
        this.jdbc = jdbc;
        this.aiService = aiService;
        this.objectMapper = objectMapper;
    }

    @PostMapping
    public ResponseEntity<DocumentResponse> createDocument(
            @Valid @RequestBody(required = false) CreateRequest request,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        DocumentOwner owner = resolveOwner(principal, session);
        if (request != null && request.workspaceId() != null) owner = owner.inWorkspace(request.workspaceId());
        Document document = request == null ? documentService.createDocument(owner)
                : documentService.createDocument(owner, request.title(), request.content(), request.contentJson(),
                        request.kind(), request.parentId());
        URI location = URI.create("/api/documents/" + document.getId());
        return ResponseEntity.created(location).body(toResponse(document));
    }

    @PostMapping("/{id}/duplicate")
    public ResponseEntity<DocumentResponse> duplicateDocument(
            @PathVariable String id,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        Document document = documentService.duplicateDocument(id, resolveOwner(principal, session));
        URI location = URI.create("/api/documents/" + document.getId());
        return ResponseEntity.created(location).body(toResponse(document));
    }

    @GetMapping("/health")
    public ResponseEntity<String> health() {
        try {
            jdbc.queryForObject("SELECT 1", Integer.class);
            return ResponseEntity.ok("OK");
        } catch (org.springframework.dao.DataAccessException exception) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body("Unavailable");
        }
    }

    @GetMapping
    public List<DocumentResponse> getAllDocuments(
            @RequestParam(required = false) String workspaceId,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        DocumentOwner owner = resolveOwner(principal, session);
        return documentService.getAllDocuments(workspaceId == null ? owner : owner.inWorkspace(workspaceId)).stream()
                .map(this::toResponse)
                .toList();
    }

    @GetMapping("/{id}")
    public DocumentResponse getDocument(
            @PathVariable String id,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        return toResponse(documentService.getDocument(id, resolveOwner(principal, session)));
    }

    @GetMapping("/trash")
    public List<DocumentResponse> getTrash(
            @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return documentService.getTrash(resolveOwner(principal, session)).stream()
                .map(this::toResponse).toList();
    }

    @PostMapping("/trash/{id}/restore")
    public DocumentResponse restoreDocument(
            @PathVariable String id,
            @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return toResponse(documentService.restoreDocument(id, resolveOwner(principal, session)));
    }

    @DeleteMapping("/trash/{id}")
    public ResponseEntity<Void> permanentlyDeleteDocument(
            @PathVariable String id,
            @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        documentService.permanentlyDeleteDocument(id, resolveOwner(principal, session));
        return ResponseEntity.noContent().build();
    }

    @PutMapping("/{id}")
    public DocumentResponse updateDocument(
            @PathVariable String id,
            @Valid @RequestBody DocumentRequest request,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        return toResponse(documentService.updateDocument(
                id, resolveOwner(principal, session), request.title(), request.content(), request.contentJson(), request.revision()));
    }

    @PostMapping(value = "/{id}/ai", headers = "X-OrbitBot-Stream!=true")
    public ResponseEntity<AiResponse> askAi(
            @PathVariable String id,
            @Valid @RequestBody AiRequest request,
            @RequestHeader(value = "Idempotency-Key", required = false) UUID idempotencyKey,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session,
            HttpServletRequest servletRequest) {
        var edit = prepareAi(id, request, idempotencyKey, resolveOwner(principal, session),
                servletRequest.getRemoteAddr(), false);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(aiResponse(aiService.respond(edit.execution(), null), edit));
    }

    @PostMapping(value = "/{id}/ai", headers = "X-OrbitBot-Stream=true")
    public ResponseEntity<StreamingResponseBody> askAiStream(
            @PathVariable String id,
            @Valid @RequestBody AiRequest request,
            @RequestHeader(value = "Idempotency-Key", required = false) UUID idempotencyKey,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session,
            HttpServletRequest servletRequest,
            HttpServletResponse servletResponse) {
        var edit = prepareAi(id, request, idempotencyKey, resolveOwner(principal, session),
                servletRequest.getRemoteAddr(), true);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .header("X-Accel-Buffering", "no")
                .contentType(MediaType.APPLICATION_NDJSON).body(output -> streamAi(output, servletResponse, edit));
    }

    private DocumentAiRequest prepareAi(String id, AiRequest request, UUID idempotencyKey,
            DocumentOwner owner, String address, boolean stream) {
        Document document = documentService.getDocument(id, owner);
        if (request.revision() != null && document.getRevision() != request.revision()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "The document changed. Request a fresh edit.");
        }
        String scope = request.scope() == null ? "document" : request.scope();
        boolean scopedSelection = "selected".equals(scope) || "section".equals(scope);
        boolean selectionOnly = scopedSelection && !request.includeDocumentContext();
        String intent = request.intent() == null ? "auto" : request.intent();
        boolean autocomplete = "autocomplete".equals(intent);
        boolean workspaceReview = request.workspaceReferences() != null;
        if (workspaceReview && (!"reply".equals(intent) || !"document".equals(scope) || document.isArchived()
                || request.referenceIds() != null || request.selectedText() != null || request.structure() != null
                || !request.conversation().isEmpty())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose active documents for a read-only answer.");
        }
        if (autocomplete && (!selectionOnly || request.selectedText() == null || request.selectedText().length() > 800
                || request.selectedStructure() != null || !request.conversation().isEmpty()
                || request.referenceIds() != null || request.writingStyle() != null || request.styleSample() != null)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Autocomplete requires a short excerpt only.");
        }
        if ("review".equals(intent) && "cursor".equals(scope)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose a passage or the whole note for review.");
        }
        var references = new ArrayList<DeepSeekAiService.Reference>();
        var referenceIds = workspaceReview ? List.copyOf(request.workspaceReferences().keySet()) : request.referenceIds();
        if (referenceIds != null) {
            for (String referenceId : referenceIds.stream().distinct().toList()) {
                Document reference = documentService.getDocument(referenceId, owner.inWorkspace(document.getWorkspaceId()));
                if (reference.isArchived() || id.equals(referenceId)) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose another active note.");
                }
                if (workspaceReview && reference.getRevision() != request.workspaceReferences().get(referenceId).longValue()) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT, "A source changed. Refresh the workspace and try again.");
                }
                String text = workspaceReview ? DocumentContentText.forWorkspaceReview(reference.getContent(), null)
                        : DocumentContentText.toPlainText(reference.getContent());
                references.add(new DeepSeekAiService.Reference(reference.getTitle(),
                        DocumentAiContext.referenceExcerpt(text, request.instruction())));
            }
        }
        var context = new DeepSeekAiService.WritingContext(request.writingStyle(), request.styleSample(), references);
        boolean generateTitle = "auto".equals(intent) && isUntitled(document.getTitle());
        if ("rewrite".equals(intent) && !scopedSelection) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Select the passage you want to rewrite.");
        }
        if (scopedSelection && (request.selectedText() == null || request.selectedText().isBlank())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Select text for this edit.");
        }
        List<String> headings = new ArrayList<>();
        String documentText = workspaceReview ? DocumentContentText.forWorkspaceReview(document.getContent(), headings)
                : selectionOnly ? "" : DocumentContentText.toPlainText(document.getContent(), headings);
        AiUsageService.Execution execution = aiService.reserve(
                owner, address, idempotencyKey, id,
                selectionOnly ? null : document.getTitle(),
                documentText,
                selectionOnly || workspaceReview ? null : objectMapper.valueToTree(document.getContentJson()),
                headings,
                selectionOnly ? request.selectedStructure() : request.structure(),
                request.selectedText(),
                scope,
                request.instruction(),
                (Boolean.TRUE.equals(request.includeConversation())
                        || (request.includeConversation() == null && !selectionOnly)
                        ? request.conversation() : List.<AiConversationMessage>of()).stream()
                        .map(message -> new DeepSeekAiService.ConversationMessage(message.role(), message.content()))
                        .toList(), stream, generateTitle, intent, context);
        String editableText = "document".equals(scope) ? documentText : request.selectedText();
        return new DocumentAiRequest(execution, id, owner, scope, editableText, document.getRevision(), generateTitle, intent);
    }

    private void streamAi(OutputStream output, HttpServletResponse response, DocumentAiRequest edit) {
        var events = new AiResponseStream(output, response);
        events.send("started", true);
        try {
            var answer = aiService.respond(edit.execution(), preview -> events.send("preview", preview));
            events.send("result", aiResponse(answer, edit));
        } catch (DeepSeekAiService.AiUnavailableException failure) {
            events.send("error", failure.getMessage());
        } catch (ResponseStatusException failure) {
            events.send("error", failure.getReason());
        } catch (IllegalArgumentException failure) {
            events.send("error", "The document is no longer available.");
        }
    }

    private AiResponse aiResponse(AiUsageService.Answer answer, DocumentAiRequest edit) {
        DeepSeekAiService.AiResult result = answer.result();
        documentService.getDocument(edit.id(), edit.owner());
        List<AiEditResponse> changes = result.changes().stream()
                .filter(change -> {
                    if ("reply".equals(edit.intent()) || "autocomplete".equals(edit.intent())) return false;
                    if ("continue".equals(edit.intent()) || "cursor".equals(edit.scope())) {
                        return change.anchor().isEmpty() && !change.replacement().isBlank();
                    }
                    return countOccurrences(edit.editableText(), change.anchor()) == 1;
                })
                .map(change -> new AiEditResponse(change.kind(), change.anchor(), change.replacement(), change.summary()))
                .toList();
        boolean wrongOperation = result.operations().stream().anyMatch(operation -> {
            String target = operation.target().path("kind").stringValue("");
            return switch (edit.intent()) {
                case "reply", "review", "autocomplete" -> true;
                case "rewrite" -> !("replace_text".equals(operation.action()) && "selection".equals(target));
                case "continue" -> !("insert_content".equals(operation.action()) && "cursor".equals(target)
                        && !operation.content().isBlank());
                default -> false;
            };
        });
        boolean wrongChange = !"auto".equals(edit.intent()) && !"review".equals(edit.intent())
                && changes.size() != result.changes().size();
        boolean intentMismatch = wrongOperation || wrongChange;
        DocumentAiContext context = edit.execution().context();
        var sources = context.sources().stream()
                .filter(source -> result.sources().contains(source.id()))
                .toList();
        var sectionsUsed = context.limited()
                ? context.sources().stream().map(DocumentAiContext.Source::label).distinct().toList()
                : List.<String>of();
        return new AiResponse(result.answer(), edit.generateTitle() ? result.suggestedTitle() : null,
                intentMismatch ? List.of() : changes, intentMismatch ? List.of() : result.operations(),
                edit.revision(), answer.usage(), sources, context.limited(), sectionsUsed, intentMismatch);
    }

    private record DocumentAiRequest(AiUsageService.Execution execution, String id, DocumentOwner owner,
            String scope, String editableText, long revision, boolean generateTitle, String intent) {}

    private boolean isUntitled(String title) {
        return title == null || title.isBlank() || title.trim().equalsIgnoreCase("Untitled");
    }

    private final class AiResponseStream {
        private final OutputStream output;
        private final HttpServletResponse response;
        private boolean disconnected;

        private AiResponseStream(OutputStream output, HttpServletResponse response) {
            this.output = output;
            this.response = response;
        }

        private synchronized void send(String type, Object payload) {
            if (disconnected) return;
            byte[] event = objectMapper.writeValueAsBytes(Map.of("type", type, "data", payload));
            try {
                output.write(event);
                output.write('\n');
                response.flushBuffer();
            } catch (IOException exception) {
                // The provider exchange can still finish and settle usage after the browser disconnects.
                disconnected = true;
            }
        }
    }

    @PutMapping("/{id}/organization")
    public DocumentResponse updateDocumentOrganization(
            @PathVariable String id,
            @Valid @RequestBody OrganizationRequest request,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        return toResponse(documentService.organize(
                id,
                resolveOwner(principal, session),
                request.parentId(),
                request.favorite(), request.archived(), request.direction(), request.rowVersion()));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> deleteDocument(
            @PathVariable String id,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        documentService.deleteDocument(id, resolveOwner(principal, session));
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{id}/export/{format}")
    public ResponseEntity<byte[]> exportDocument(
            @PathVariable String id,
            @PathVariable String format,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) throws IOException {
        DocumentExportService.ExportedDocument exported =
                documentExportService.export(id, format, resolveOwner(principal, session));
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(exported.contentType()))
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                        .filename(exported.filename(), StandardCharsets.UTF_8)
                        .build()
                        .toString())
                .cacheControl(CacheControl.noStore())
                .body(exported.content());
    }

    @GetMapping("/{id}/share/whatsapp")
    public WhatsAppShareResponse createWhatsAppShare(
            @PathVariable String id,
            @AuthenticationPrincipal AppUserDetails principal,
            HttpSession session) {
        return new WhatsAppShareResponse(whatsAppShareService.createShareUrl(id, resolveOwner(principal, session)));
    }

    @GetMapping("/archive")
    public List<DocumentResponse> archive(@AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return documentService.getArchive(resolveOwner(principal, session)).stream().map(this::toResponse).toList();
    }
    @PutMapping("/{id}/appearance")
    public DocumentResponse appearance(@PathVariable String id, @Valid @RequestBody AppearanceRequest request,
            @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return toResponse(documentService.updateAppearance(id, resolveOwner(principal, session), request.icon(), request.coverRef(), request.rowVersion()));
    }
    @GetMapping("/{id}/versions")
    public List<VersionSummary> versions(@PathVariable String id, @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return documentService.getVersions(id, resolveOwner(principal, session)).stream().map(VersionSummary::from).toList();
    }
    @PostMapping("/{id}/versions")
    public VersionSummary checkpoint(@PathVariable String id, @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return VersionSummary.from(documentService.createCheckpoint(id, resolveOwner(principal, session)));
    }
    @GetMapping("/{id}/versions/{versionId}")
    public DocumentVersion version(@PathVariable String id, @PathVariable String versionId,
            @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return documentService.getVersion(id, versionId, resolveOwner(principal, session));
    }
    @PostMapping("/{id}/versions/{versionId}/restore")
    public DocumentResponse restoreVersion(@PathVariable String id, @PathVariable String versionId,
            @Valid @RequestBody RestoreVersionRequest request, @AuthenticationPrincipal AppUserDetails principal, HttpSession session) {
        return toResponse(documentService.restoreVersion(id, versionId, resolveOwner(principal, session), request.revision()));
    }

    @ExceptionHandler(IllegalArgumentException.class)
    public ResponseEntity<Void> handleDocumentNotFound() {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
    }

    @ExceptionHandler(DeepSeekAiService.AiUnavailableException.class)
    public ResponseEntity<Map<String, String>> handleAiUnavailable(DeepSeekAiService.AiUnavailableException exception) {
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(Map.of("message", exception.getMessage()));
    }

    @ExceptionHandler(AiQuotaExceededException.class)
    public ResponseEntity<AiQuotaError> handleAiQuota(AiQuotaExceededException exception) {
        HttpStatus status = switch (exception.reason()) {
            case INPUT_TOO_LARGE -> HttpStatus.BAD_REQUEST;
            case DUPLICATE_REQUEST -> HttpStatus.CONFLICT;
            default -> HttpStatus.TOO_MANY_REQUESTS;
        };
        var response = ResponseEntity.status(status).cacheControl(CacheControl.noStore());
        if (exception.retryAt() != null) {
            long seconds = Duration.between(Instant.now(), exception.retryAt().toInstant()).toSeconds() + 1;
            response.header(HttpHeaders.RETRY_AFTER, Long.toString(Math.max(1, seconds)));
        }
        return response.body(new AiQuotaError(exception.reason().name(), exception.getMessage()));
    }

    public record CreateRequest(@Size(max=160) String title, @Size(max=5000000) String content,
            Map<String,Object> contentJson, @Size(max=36) String workspaceId,
            @Pattern(regexp="note|project|folder") String kind, @Size(max=36) String parentId) {}
    public record DocumentRequest(@NotNull @Size(max=160) String title, @NotNull @Size(max=5000000) String content,
            Map<String,Object> contentJson, @Min(1) Long revision) {}
    public record OrganizationRequest(@Size(max=36) String parentId, Boolean favorite, Boolean archived,
            @Pattern(regexp="up|down") String direction, @Min(0) Long rowVersion) {}
    public record AppearanceRequest(@Size(max=32) String icon,
            @Size(max=2048) @Pattern(regexp="^(https?://[^\\s]+|/[^/][^\\s]*|)$") String coverRef, @Min(0) Long rowVersion) {}
    public record RestoreVersionRequest(@NotNull @Min(1) Long revision) {}
    public record AiRequest(
            @NotBlank @Size(max=4000) String instruction,
            @Size(max=10000) String selectedText,
            @Size(max=24000) String structure,
            @Size(max=24000) String selectedStructure,
            @Pattern(regexp="selected|section|document|cursor") String scope,
            @Pattern(regexp="auto|reply|rewrite|continue|edit|review|autocomplete") String intent,
            @Size(max=3) List<@NotBlank @Size(max=36) String> referenceIds,
            @Size(max=3) Map<@NotBlank @Size(max=36) String, @NotNull @Min(1) Long> workspaceReferences,
            @Size(max=500) String writingStyle,
            @Size(max=800) String styleSample,
            @NotNull @Min(1) Long revision,
            boolean includeDocumentContext,
            Boolean includeConversation,
            @Size(max=8) List<@Valid AiConversationMessage> conversation) {
        public List<AiConversationMessage> conversation() {
            return conversation == null ? List.of() : conversation.stream()
                    .filter(message -> message != null && message.role() != null && message.content() != null)
                    .limit(8).toList();
        }
    }
    public record AiConversationMessage(
            @Pattern(regexp="user|assistant") String role,
            @NotBlank @Size(max=4000) String content) {}
    public record AiEditResponse(String kind, String anchor, String replacement, String summary) {}
    public record AiResponse(String answer, String suggestedTitle, List<AiEditResponse> changes,
            List<DeepSeekAiService.AiOperation> operations, long revision, AiUsageResponse usage,
            List<DocumentAiContext.Source> sources, boolean limitedContext, List<String> sectionsUsed,
            boolean intentMismatch) {}
    public record AiQuotaError(String code, String message) {}
    public record VersionSummary(String id, long revision, String title, long createdAt, String editorUserId, String reason) {
        static VersionSummary from(DocumentVersion version) {
            return new VersionSummary(version.getId(), version.getRevision(), version.getTitle(), version.getCreatedAt(), version.getEditorUserId(), version.getReason());
        }
    }
    public record DocumentResponse(String id, String title, String content, long createdAt, long updatedAt,
            String parentId, boolean favorite, Long deletedAt, String workspaceId, String ownerId,
            String contentFormat, int formatVersion, Map<String,Object> contentJson, String icon, String coverRef,
            boolean archived, long sortOrder, long lastEditedAt, long revision, long rowVersion, String kind) {}

    public record WhatsAppShareResponse(String shareUrl) {
    }

    private DocumentOwner resolveOwner(AppUserDetails principal, HttpSession session) {
        return principal == null
                ? DocumentOwner.guest(guestSessionService.getOrCreateGuestId(session))
                : DocumentOwner.user(principal.userId());
    }

    private int countOccurrences(String content, String target) {
        if (content == null || target == null || target.isBlank()) return 0;
        int count = 0;
        for (int position = content.indexOf(target); position >= 0; position = content.indexOf(target, position + 1)) {
            count++;
            if (count > 1) return count;
        }
        return count;
    }

    private DocumentResponse toResponse(Document document) {
        return new DocumentResponse(
                document.getId(),
                document.getTitle(),
                document.getContent(),
                document.getCreatedAt(),
                document.getUpdatedAt(),
                document.getParentId(),
                document.isFavorite(),
                document.getDeletedAt(), document.getWorkspaceId(),
                document.getOwnerUser() == null ? null : document.getOwnerUser().getId(),
                document.getContentFormat(), document.getFormatVersion(), document.getContentJson(), document.getIcon(), document.getCoverRef(),
                document.isArchived(), document.getSortOrder(), document.getLastEditedAt(), document.getRevision(), document.getRowVersion(), document.getDocumentKind());
    }
}
