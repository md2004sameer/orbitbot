package com.orbitbot.export;

import java.io.IOException;

import com.orbitbot.model.Document;

public interface DocumentExporter {

    String format();

    String contentType();

    String fileExtension();

    default byte[] export(Document document) throws IOException {
        return export(document.getTitle(), document.getContent());
    }

    byte[] export(String title, String content) throws IOException;
}
