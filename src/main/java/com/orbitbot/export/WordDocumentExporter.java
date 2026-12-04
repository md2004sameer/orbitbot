package com.orbitbot.export;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import org.springframework.stereotype.Component;

import com.orbitbot.model.Document;
import com.orbitbot.util.DocumentContentText;
import com.orbitbot.util.DocumentContentText.Block;
import com.orbitbot.util.DocumentContentText.TableBlock;
import com.orbitbot.util.DocumentContentText.TableRow;
import com.orbitbot.util.DocumentContentText.TextBlock;

@Component
public class WordDocumentExporter implements DocumentExporter {

    private static final String WORD_NAMESPACE =
            "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    @Override
    public String format() {
        return "docx";
    }

    @Override
    public String contentType() {
        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }

    @Override
    public String fileExtension() {
        return ".docx";
    }

    @Override
    public byte[] export(Document document) throws IOException {
        try (ByteArrayOutputStream output = new ByteArrayOutputStream();
                ZipOutputStream wordFile = new ZipOutputStream(output, StandardCharsets.UTF_8)) {
            addEntry(wordFile, "[Content_Types].xml", contentTypesXml());
            addEntry(wordFile, "_rels/.rels", packageRelationshipsXml());
            addEntry(wordFile, "word/document.xml", documentXml(document));
            addEntry(wordFile, "word/styles.xml", stylesXml());
            addEntry(wordFile, "word/_rels/document.xml.rels", documentRelationshipsXml());
            wordFile.finish();
            return output.toByteArray();
        }
    }

    private String contentTypesXml() {
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                  <Default Extension="xml" ContentType="application/xml"/>
                  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
                  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
                </Types>
                """;
    }

    private String packageRelationshipsXml() {
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
                </Relationships>
                """;
    }

    private String documentRelationshipsXml() {
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
                </Relationships>
                """;
    }

    private String stylesXml() {
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <w:styles xmlns:w="%s">
                  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
                    <w:name w:val="Normal"/>
                    <w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:color w:val="30342E"/><w:sz w:val="22"/></w:rPr>
                    <w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr>
                  </w:style>
                  <w:style w:type="paragraph" w:styleId="Title">
                    <w:name w:val="Title"/>
                    <w:basedOn w:val="Normal"/>
                    <w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:b/><w:color w:val="304030"/><w:sz w:val="48"/></w:rPr>
                    <w:pPr><w:spacing w:after="180"/></w:pPr>
                  </w:style>
                  <w:style w:type="paragraph" w:styleId="Subtitle">
                    <w:name w:val="Subtitle"/>
                    <w:basedOn w:val="Normal"/>
                    <w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:color w:val="6F756B"/><w:sz w:val="18"/></w:rPr>
                    <w:pPr><w:spacing w:after="300"/></w:pPr>
                  </w:style>
                </w:styles>
                """.formatted(WORD_NAMESPACE);
    }

    private String documentXml(Document document) {
        StringBuilder body = new StringBuilder();
        body.append(paragraph("Title", document.getTitle()));
        body.append(paragraph("Subtitle", "A document from OrbitBot"));
        for (Block block : DocumentContentText.toBlocks(document.getContent())) {
            if (block instanceof TextBlock textBlock) {
                for (String line : textBlock.text().split("\\R", -1)) {
                    body.append(paragraph("Normal", line));
                }
            } else if (block instanceof TableBlock tableBlock) {
                body.append(table(tableBlock));
            }
        }
        return """
                <?xml version="1.0" encoding="UTF-8" standalone="yes"?>
                <w:document xmlns:w="%s">
                  <w:body>
                    %s
                    <w:sectPr>
                      <w:pgSz w:w="11906" w:h="16838"/>
                      <w:pgMar w:top="1080" w:right="1260" w:bottom="1080" w:left="1260" w:header="720" w:footer="720" w:gutter="0"/>
                    </w:sectPr>
                  </w:body>
                </w:document>
                """.formatted(WORD_NAMESPACE, body);
    }

    private String table(TableBlock table) {
        int columnCount = table.rows().stream().mapToInt(row -> row.cells().size()).max().orElse(0);
        if (columnCount == 0) {
            return "";
        }

        StringBuilder xml = new StringBuilder("<w:tbl><w:tblPr><w:tblW w:w=\"9360\" w:type=\"dxa\"/>")
                .append("<w:tblBorders>")
                .append("<w:top w:val=\"single\" w:sz=\"4\" w:color=\"D9DCD5\"/>")
                .append("<w:left w:val=\"single\" w:sz=\"4\" w:color=\"D9DCD5\"/>")
                .append("<w:bottom w:val=\"single\" w:sz=\"4\" w:color=\"D9DCD5\"/>")
                .append("<w:right w:val=\"single\" w:sz=\"4\" w:color=\"D9DCD5\"/>")
                .append("<w:insideH w:val=\"single\" w:sz=\"4\" w:color=\"D9DCD5\"/>")
                .append("<w:insideV w:val=\"single\" w:sz=\"4\" w:color=\"D9DCD5\"/>")
                .append("</w:tblBorders></w:tblPr><w:tblGrid>");
        int columnWidth = 9360 / columnCount;
        for (int column = 0; column < columnCount; column++) {
            xml.append("<w:gridCol w:w=\"").append(columnWidth).append("\"/>");
        }
        xml.append("</w:tblGrid>");

        for (TableRow row : table.rows()) {
            xml.append("<w:tr>");
            if (row.header()) {
                xml.append("<w:trPr><w:tblHeader/></w:trPr>");
            }
            for (int column = 0; column < columnCount; column++) {
                String value = column < row.cells().size() ? row.cells().get(column) : "";
                xml.append("<w:tc><w:tcPr><w:tcW w:w=\"").append(columnWidth)
                        .append("\" w:type=\"dxa\"/>");
                if (row.header()) {
                    xml.append("<w:shd w:fill=\"F0F1ED\"/>");
                }
                xml.append("</w:tcPr>");
                for (String line : value.split("\\R", -1)) {
                    xml.append(tableCellParagraph(line, row.header()));
                }
                xml.append("</w:tc>");
            }
            xml.append("</w:tr>");
        }
        return xml.append("</w:tbl>").toString();
    }

    private String tableCellParagraph(String text, boolean header) {
        return "<w:p><w:r>" + (header ? "<w:rPr><w:b/></w:rPr>" : "")
                + "<w:t xml:space=\"preserve\">" + xmlEscape(text)
                + "</w:t></w:r></w:p>";
    }

    private String paragraph(String style, String text) {
        return "<w:p><w:pPr><w:pStyle w:val=\"" + style
                + "\"/></w:pPr><w:r><w:t xml:space=\"preserve\">" + xmlEscape(text)
                + "</w:t></w:r></w:p>";
    }

    private String xmlEscape(String text) {
        StringBuilder escaped = new StringBuilder(text.length());
        text.codePoints().forEach(codePoint -> {
            if (codePoint == '\t' || codePoint == '\n' || codePoint == '\r'
                    || codePoint >= 0x20 && codePoint <= 0xD7FF
                    || codePoint >= 0xE000 && codePoint <= 0xFFFD
                    || codePoint >= 0x10000 && codePoint <= 0x10FFFF) {
                switch (codePoint) {
                    case '&' -> escaped.append("&amp;");
                    case '<' -> escaped.append("&lt;");
                    case '>' -> escaped.append("&gt;");
                    default -> escaped.appendCodePoint(codePoint);
                }
            }
        });
        return escaped.toString();
    }

    private void addEntry(ZipOutputStream zip, String path, String contents) throws IOException {
        zip.putNextEntry(new ZipEntry(path));
        zip.write(contents.getBytes(StandardCharsets.UTF_8));
        zip.closeEntry();
    }
}
