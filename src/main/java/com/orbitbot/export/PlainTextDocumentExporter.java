package com.orbitbot.export;

import java.nio.charset.StandardCharsets;

import org.springframework.stereotype.Component;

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
    public byte[] export(String title, String content) {
        String text = title + System.lineSeparator()
                + "=".repeat(Math.max(3, title.length())) + System.lineSeparator()
                + System.lineSeparator()
                + DocumentContentText.toPlainText(content);
        return text.getBytes(StandardCharsets.UTF_8);
    }
}
