package com.orbitbot.export;

import java.io.IOException;

import com.orbitbot.model.Document;

public interface DocumentExporter {

    String format();

    String contentType();

    String fileExtension();

    byte[] export(Document document) throws IOException;
}
