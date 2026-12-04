package com.orbitbot.export;

import java.nio.charset.StandardCharsets;

import org.springframework.stereotype.Component;

import com.orbitbot.model.Document;
import com.orbitbot.util.DocumentContentText;

@Component
public class PlainTextDocumentExporter implements DocumentExporter {

    @Override
    public String format() {
        return "txt";
    }

    @Override
    public String contentType() {
        return "text/plain;charset=UTF-8";
    }

    @Override
    public String fileExtension() {
        return ".txt";
    }

    @Override
    public byte[] export(Document document) {
        String content = document.getTitle() + System.lineSeparator()
                + "=".repeat(Math.max(3, document.getTitle().length())) + System.lineSeparator()
                + System.lineSeparator()
                + DocumentContentText.toPlainText(document.getContent());
        return content.getBytes(StandardCharsets.UTF_8);
    }
}
