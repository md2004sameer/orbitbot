package com.orbitbot;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import com.orbitbot.model.Document;
import com.orbitbot.model.AppUser;
import com.orbitbot.repository.AppUserRepository;
import com.orbitbot.repository.DocumentRepository;
import com.orbitbot.service.DocumentOwner;
import com.orbitbot.service.DocumentExportService;
import com.orbitbot.service.WhatsAppShareService;
import org.springframework.security.crypto.password.PasswordEncoder;
import com.orbitbot.export.PdfDocumentExporter;
import com.orbitbot.export.PlainTextDocumentExporter;
import com.orbitbot.export.WordDocumentExporter;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(properties = {
        "spring.profiles.active=h2-test",
        "spring.config.import=",
        "DATABASE_SCHEMA=PUBLIC",
        "spring.datasource.username=sa", "spring.datasource.password=",
        "spring.autoconfigure.exclude=org.springframework.boot.session.jdbc.autoconfigure.JdbcSessionAutoConfiguration",
		"spring.datasource.url=jdbc:h2:mem:orbitbot-test;DB_CLOSE_DELAY=-1"
})
class OrbitBotApplicationTests {

	@Autowired
	private DocumentRepository documentRepository;

	@Autowired
	private AppUserRepository appUserRepository;

    @Autowired private com.orbitbot.service.WorkspaceService workspaceService;

	@Autowired
	private PasswordEncoder passwordEncoder;

	@Autowired
	private PlainTextDocumentExporter plainTextDocumentExporter;

	@Autowired
	private DocumentExportService documentExportService;

	@Autowired
	private PdfDocumentExporter pdfDocumentExporter;

	@Autowired
	private WordDocumentExporter wordDocumentExporter;

	@Autowired
	private WhatsAppShareService whatsAppShareService;

	@Test
	void contextLoads() {
	}

	@Test
	void documentsPersistThroughTheRepository() {
		Document document = documentRepository.save(new Document());
		Document savedDocument = documentRepository.findById(document.getId()).orElseThrow();

		assertThat(savedDocument.getTitle()).isEqualTo("Untitled");
	}

	@Test
	void exportsPlainTextWithTitleAndContent() throws Exception {
		Document document = sampleDocument();

		String text = new String(plainTextDocumentExporter.export(document), StandardCharsets.UTF_8);

		assertThat(text).contains("A thoughtful note", "First sentence.", "Second paragraph.");
	}

	@Test
	void exportServiceSelectsTheExporterAndCreatesASafeFilename() throws Exception {
		Document document = sampleDocument();
		AppUser owner = createUser();
		document.setOwnerUser(owner);
        document.setWorkspaceId(owner.getId());
		document.setTitle("My note / 1");
		documentRepository.save(document);

		DocumentExportService.ExportedDocument exported =
				documentExportService.export(document.getId(), "txt", DocumentOwner.user(owner.getId()));

		assertThat(exported.filename()).isEqualTo("My note _ 1.txt");
		assertThat(exported.contentType()).isEqualTo("text/plain;charset=UTF-8");
	}

	@Test
	void untitledExportsUseTheFirstNonBlankLineAsTheTitleAndFilename() throws Exception {
		Document document = new Document();
		AppUser owner = createUser();
		DocumentOwner documentOwner = DocumentOwner.user(owner.getId());
		document.setOwnerUser(owner);
		document.setWorkspaceId(owner.getId());
		document.setContent("<p><br></p><h2>Project <strong>brief</strong></h2><p>More detail.</p>");
		documentRepository.save(document);

		var text = documentExportService.export(document.getId(), "txt", documentOwner);
		assertThat(text.filename()).isEqualTo("Project brief.txt");
		assertThat(new String(text.content(), StandardCharsets.UTF_8)).startsWith("Project brief" + System.lineSeparator());

		var pdf = documentExportService.export(document.getId(), "pdf", documentOwner);
		assertThat(pdf.filename()).isEqualTo("Project brief.pdf");
		assertThat(new String(pdf.content(), StandardCharsets.ISO_8859_1))
				.contains("/F2 26 Tf 1 0 0 1 58 670 Tm (Project brief)");

		var word = documentExportService.export(document.getId(), "docx", documentOwner);
		assertThat(word.filename()).isEqualTo("Project brief.docx");
		try (ZipInputStream wordFile = new ZipInputStream(new java.io.ByteArrayInputStream(word.content()))) {
			ZipEntry entry;
			do {
				entry = wordFile.getNextEntry();
			} while (entry != null && !entry.getName().equals("word/document.xml"));
			assertThat(entry).isNotNull();
			assertThat(new String(wordFile.readAllBytes(), StandardCharsets.UTF_8))
					.contains("<w:pStyle w:val=\"Title\"/></w:pPr><w:r><w:t xml:space=\"preserve\">Project brief</w:t>");
		}
		assertThat(documentRepository.findById(document.getId()).orElseThrow().getTitle()).isEqualTo("Untitled");
	}

	@Test
	void exportsReadablePdfWithOrbitBotFormatting() throws Exception {
		byte[] pdfBytes = pdfDocumentExporter.export(sampleDocument());

		String pdf = new String(pdfBytes, StandardCharsets.ISO_8859_1);
		assertThat(pdf).startsWith("%PDF-1.4");
		assertThat(pdf).contains("O R B I T B O T", "Made with OrbitBot", "A thoughtful note",
				"First sentence.", "Second paragraph.", "xref", "%%EOF");
	}

	@Test
	void exportsRichTextDocumentsAsReadablePlainText() throws Exception {
		Document document = sampleDocument();
		AppUser owner = createUser();
		document.setOwnerUser(owner);
        document.setWorkspaceId(owner.getId());
		document.setContent("<h1>A heading</h1><p>First <strong>sentence</strong>.</p><p>Second paragraph.</p>");
		documentRepository.save(document);

		String plainText = new String(plainTextDocumentExporter.export(document), StandardCharsets.UTF_8);
		assertThat(plainText).contains("A heading", "First sentence.", "Second paragraph.")
				.doesNotContain("<strong>");

		String pdf = new String(pdfDocumentExporter.export(document), StandardCharsets.ISO_8859_1);
		assertThat(pdf).contains("A heading", "First sentence.", "Second paragraph.")
				.doesNotContain("<strong>");

		Map<String, String> wordEntries = new HashMap<>();
		try (ZipInputStream wordFile = new ZipInputStream(
				new java.io.ByteArrayInputStream(wordDocumentExporter.export(document)))) {
			ZipEntry entry;
			while ((entry = wordFile.getNextEntry()) != null) {
				ByteArrayOutputStream contents = new ByteArrayOutputStream();
				wordFile.transferTo(contents);
				wordEntries.put(entry.getName(), contents.toString(StandardCharsets.UTF_8));
			}
		}
		assertThat(wordEntries.get("word/document.xml"))
				.contains("A heading", "First sentence.", "Second paragraph.")
				.doesNotContain("<strong>");

		String shareUrl = whatsAppShareService.createShareUrl(document.getId(), DocumentOwner.user(owner.getId()));
		assertThat(shareUrl).contains("A+heading", "First+sentence.", "Second+paragraph.")
				.doesNotContain("%3Cstrong%3E");
	}

	@Test
	void exportsTablesAsWordTablesAndReadablePdfAndText() throws Exception {
		Document document = sampleDocument();
		document.setContent("""
				<p>Before the table</p>
				<table><tbody>
				  <tr><th><p>Item</p></th><th><p>Count</p></th></tr>
				  <tr><td><p>Tea</p></td><td><p>2</p></td></tr>
				</tbody></table>
				<p>After the table</p>
				""");

		String text = new String(plainTextDocumentExporter.export(document), StandardCharsets.UTF_8);
		assertThat(text).contains("Item\tCount", "Tea\t2");

		String pdf = new String(pdfDocumentExporter.export(document), StandardCharsets.ISO_8859_1);
		assertThat(pdf).contains("Item", "Count", "Tea", " re S Q");

		Map<String, String> wordEntries = new HashMap<>();
		try (ZipInputStream wordFile = new ZipInputStream(
				new java.io.ByteArrayInputStream(wordDocumentExporter.export(document)))) {
			ZipEntry entry;
			while ((entry = wordFile.getNextEntry()) != null) {
				ByteArrayOutputStream contents = new ByteArrayOutputStream();
				wordFile.transferTo(contents);
				wordEntries.put(entry.getName(), contents.toString(StandardCharsets.UTF_8));
			}
		}
		assertThat(wordEntries.get("word/document.xml"))
				.contains("<w:tbl>", "<w:tblHeader/>", "<w:tc>", "Item", "Tea", "Count");
	}

	@Test
	void exportsWordDocumentWithTitleAndContent() throws Exception {
		byte[] wordBytes = wordDocumentExporter.export(sampleDocument());

		Map<String, String> entries = new HashMap<>();
		try (ZipInputStream wordFile = new ZipInputStream(new java.io.ByteArrayInputStream(wordBytes))) {
			ZipEntry entry;
			while ((entry = wordFile.getNextEntry()) != null) {
				ByteArrayOutputStream contents = new ByteArrayOutputStream();
				wordFile.transferTo(contents);
				entries.put(entry.getName(), contents.toString(StandardCharsets.UTF_8));
			}
		}
		assertThat(entries).containsKeys("[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml");
		assertThat(entries.get("word/document.xml"))
				.contains("A document from OrbitBot", "A thoughtful note", "First sentence.", "Second paragraph.");
	}

	@Test
	void createsWhatsAppShareUrlWithEncodedDocumentText() {
		Document document = sampleDocument();
		AppUser owner = createUser();
		document.setOwnerUser(owner);
        document.setWorkspaceId(owner.getId());
		documentRepository.save(document);

		String shareUrl = whatsAppShareService.createShareUrl(document.getId(), DocumentOwner.user(owner.getId()));

		assertThat(shareUrl)
				.startsWith("https://wa.me/?text=")
				.contains("A+thoughtful+note")
				.contains("First+sentence.")
				.contains("Second+paragraph.");
	}

	private Document sampleDocument() {
		Document document = new Document();
		document.setTitle("A thoughtful note");
		document.setContent("First sentence.\nSecond paragraph.");
		return document;
	}

	private AppUser createUser() {
		String email = "test-" + java.util.UUID.randomUUID() + "@example.com";
		AppUser user = appUserRepository.save(new AppUser("Test user", email, passwordEncoder.encode("password123"), "#617459"));
        workspaceService.defaultForUser(user.getId());
        return user;
	}

}
