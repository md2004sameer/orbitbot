package com.orbitbot.service;

import java.io.IOException;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;

import com.orbitbot.export.DocumentExporter;
import com.orbitbot.model.Document;
import com.orbitbot.util.DocumentContentText;

@Service
public class DocumentExportService {

    private static final Pattern INVALID_FILENAME_CHARACTERS = Pattern.compile("[^\\p{L}\\p{N}._ -]");
    private static final int MAX_INFERRED_TITLE_LENGTH = 60;

    private final DocumentService documentService;
    private final Map<String, DocumentExporter> exporters;

    public DocumentExportService(DocumentService documentService, List<DocumentExporter> exporters) {
        this.documentService = documentService;
        this.exporters = exporters.stream().collect(Collectors.toUnmodifiableMap(
                exporter -> exporter.format().toLowerCase(Locale.ROOT),
                Function.identity()));
    }

    public ExportedDocument export(String documentId, String format, DocumentOwner owner) throws IOException {
        Document document = documentService.getDocument(documentId, owner);
        DocumentExporter exporter = exporters.get(format.toLowerCase(Locale.ROOT));
        if (exporter == null) {
            throw new IllegalArgumentException("Unsupported document export format: " + format);
        }

        String title = resolveTitle(document);
        String safeTitle = INVALID_FILENAME_CHARACTERS.matcher(title).replaceAll("_")
                .replaceAll("\\s+", " ")
                .replaceAll("^[. ]+|[. ]+$", "");
        if (safeTitle.isBlank()) {
            safeTitle = "document";
        }
        return new ExportedDocument(
                safeTitle + exporter.fileExtension(),
                exporter.contentType(),
                exporter.export(title, document.getContent()));
    }

    private String resolveTitle(Document document) {
        String title = document.getTitle();
        if (title != null && !title.isBlank() && !title.equals("Untitled")) {
            return title;
        }

        String firstLine = DocumentContentText.toPlainText(document.getContent()).lines()
                .map(line -> line.replaceAll("(?U)\\s+", " ").strip())
                .filter(line -> !line.isEmpty())
                .findFirst().orElse("Untitled");
        int length = Math.min(MAX_INFERRED_TITLE_LENGTH, firstLine.codePointCount(0, firstLine.length()));
        return firstLine.substring(0, firstLine.offsetByCodePoints(0, length)).stripTrailing();
    }

    public record ExportedDocument(String filename, String contentType, byte[] content) {
    }
}
