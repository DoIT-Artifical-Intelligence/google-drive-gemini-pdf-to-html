// --- Configuration ---
const GEMINI_API_KEY =
  PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY");
const FOLDER_ID =
  PropertiesService.getScriptProperties().getProperty("FOLDER_ID"); // The Google Drive folder that this will run in
const CHAT_WEBHOOK_URL =
  PropertiesService.getScriptProperties().getProperty("CHAT_WEBHOOK_URL");
const GEMINI_MODEL = "gemini-2.5-pro";
const MAX_INLINE_DATA_BYTES = 4 * 1024 * 1024; // Approx 4MB limit for inline data
const SYSTEM_PROMPT = `
You are a web accessibility expert. Can you convert this pdf to html and ensure it adheres to Accessibility Guidelines (WCAG) 2.1 Level AA?

You can use tailwindcss.

If there are images in the pdf you can add a placeholder in the html file such as [INSERT IMAGE OF [IMAGE DESCRIPTION]].

The output must only be html code and nothing else which includes text and markdown code backticks like \`\`\`html [HTML CODE]\`\`\`. You must only return HTML CODE.`;
const USER_PROMPT =
  "Please convert the attached PDF file named '{filename}' to HTML based on the system instructions.";

// ====================================================================
//   MAIN FUNCTION - Triggered every minute
// ====================================================================
/**
 * Checks the specified Google Drive folder for new PDF files, posts notifications,
 * attempts to convert the PDF to HTML using Gemini, creates the HTML file,
 * and posts notifications for the conversion result.
 * This function should be run on a time-driven trigger.
 */
function checkFolderForNewFilesAndConvert() {
  try {
    const folder = DriveApp.getFolderById(FOLDER_ID);
    const filesIterator = folder.getFiles();

    const knownFileIdsStr =
      PropertiesService.getScriptProperties().getProperty("knownFileIds") || "";
    const knownFileIds = knownFileIdsStr ? JSON.parse(knownFileIdsStr) : {};
    const currentFileIds = {};
    const newPDFFiles = [];

    while (filesIterator.hasNext()) {
      const file = filesIterator.next();
      const fileId = file.getId();
      currentFileIds[fileId] = true;
      const mimeType = file.getMimeType();

      if (!knownFileIds[fileId] && mimeType === MimeType.PDF) {
        newPDFFiles.push({ id: fileId, name: file.getName() });
        Logger.log(`New PDF file detected: ${file.getName()} (ID: ${fileId})`);
      } else if (!knownFileIds[fileId]) {
        Logger.log(
          `New non-PDF file detected (ignored): ${file.getName()} (Type: ${mimeType})`
        );
      }
    }

    if (newPDFFiles.length > 0) {
      newPDFFiles.forEach((fileInfo) => {
        postToChat(`Received PDF: ${fileInfo.name}`);

        let htmlFilename = "";
        try {
          htmlFilename = generateHtmlFilename(fileInfo.name);
          Logger.log(`Attempting conversion for: ${fileInfo.name}`);
          const conversionResult = generateHtmlFromPdf(fileInfo.id);

          if (conversionResult.success) {
            const htmlFile = folder.createFile(
              htmlFilename,
              conversionResult.htmlContent,
              MimeType.HTML
            );
            Logger.log(
              `Successfully created HTML file: ${htmlFilename} (ID: ${htmlFile.getId()})`
            );
            postToChat(`Created HTML: ${htmlFilename}`);
          } else {
            Logger.log(
              `ERROR converting PDF ${fileInfo.name}: ${conversionResult.error}`
            );
            postToChat(
              `ERROR converting ${fileInfo.name} to HTML: ${conversionResult.error}`
            );
          }
        } catch (processError) {
          Logger.log(
            `ERROR processing PDF file ${fileInfo.name} (intended HTML name: ${
              htmlFilename || "N/A"
            }): ${processError.message}\n${processError.stack}`
          );
          postToChat(
            `ERROR processing ${fileInfo.name}: ${processError.message}`,
          );
        }
      });

      PropertiesService.getScriptProperties().setProperty(
        "knownFileIds",
        JSON.stringify(currentFileIds)
      );
      Logger.log(
        `Updated known files list. Processed ${newPDFFiles.length} new PDF file(s).`
      );
    } else {
      Logger.log("No new PDF files detected.");
      if (
        Object.keys(currentFileIds).length !== Object.keys(knownFileIds).length
      ) {
        PropertiesService.getScriptProperties().setProperty(
          "knownFileIds",
          JSON.stringify(currentFileIds)
        );
        Logger.log(
          "File list changed (no new PDFs, possible deletions), updating known files list."
        );
      }
    }
  } catch (error) {
    Logger.log(
      `FATAL Error in checkFolderForNewFilesAndConvert: ${error.message}\n${error.stack}`
    );
    postToChat(
      `FATAL Error checking Drive folder/converting PDFs: ${error.message}`,
    );
  }
}

// ====================================================================
//   HELPER FUNCTIONS
// ====================================================================

/**
 * Generates an HTML filename based on a PDF filename.
 * @param {string} pdfFilename The original PDF filename.
 * @return {string} The generated HTML filename.
 */
function generateHtmlFilename(pdfFilename) {
  let htmlFilename = pdfFilename;
  const lastDotIndex = htmlFilename.lastIndexOf(".");
  if (
    lastDotIndex > 0 &&
    htmlFilename.substring(lastDotIndex + 1).toLowerCase() === "pdf"
  ) {
    htmlFilename = htmlFilename.substring(0, lastDotIndex) + ".html";
  } else {
    htmlFilename = htmlFilename + ".html";
    Logger.log(
      `Warning: Original PDF filename "${pdfFilename}" did not end with .pdf. Appending .html.`
    );
  }
  return htmlFilename;
}

/**
 * Converts a PDF file from Drive to HTML using the Gemini API.
 * @param {string} pdfFileId The Google Drive File ID of the PDF.
 * @return {{success: boolean, htmlContent?: string, error?: string}} Result object.
 */
function generateHtmlFromPdf(pdfFileId) {
  try {
    const pdfFile = DriveApp.getFileById(pdfFileId);
    const pdfBlob = pdfFile.getBlob();
    const pdfBytes = pdfBlob.getBytes();
    const pdfName = pdfFile.getName();

    if (pdfBytes.length > MAX_INLINE_DATA_BYTES) {
      Logger.log(
        `PDF file "${pdfName}" (${pdfBytes.length} bytes) exceeds max size (${MAX_INLINE_DATA_BYTES} bytes) for inline data.`
      );
      return {
        success: false,
        error: `PDF size (${(pdfBytes.length / 1024 / 1024).toFixed(
          1
        )}MB) exceeds limit.`,
      }; // Show MB
    }
    Logger.log(`PDF size: ${pdfBytes.length} bytes.`);

    const base64PdfData = Utilities.base64Encode(pdfBytes);
    Logger.log(`Encoded PDF to Base64 (length: ${base64PdfData.length})`);

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;
    const userPrompt = USER_PROMPT.replace("{filename}", pdfName);

    const payload = {
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType: MimeType.PDF, data: base64PdfData } },
            { text: userPrompt },
          ],
        },
      ],
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      generationConfig: {
        responseMimeType: "text/plain",
      },
    };

    const options = {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    };

    Logger.log(`Calling Gemini API for PDF: ${pdfName}`);
    const response = UrlFetchApp.fetch(url, options);
    const responseCode = response.getResponseCode();
    const responseBody = response.getContentText();
    Logger.log(`Gemini Response Code: ${responseCode}`);

    if (responseCode === 200) {
      const data = JSON.parse(responseBody);
      let generatedText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

      if (generatedText) {
        Logger.log("Gemini conversion successful.");
        // --- Post-process: Remove potential markdown fences (though responseMimeType should help) ---
        if (generatedText.startsWith("```html\n")) {
          generatedText = generatedText.substring("```html\n".length);
          if (generatedText.endsWith("\n```")) {
            generatedText = generatedText.substring(
              0,
              generatedText.length - "\n```".length
            );
          } else if (generatedText.endsWith("```")) {
            generatedText = generatedText.substring(
              0,
              generatedText.length - "```".length
            );
          }
          Logger.log("Removed markdown code fences (html tag).");
        } else if (generatedText.startsWith("```")) {
          generatedText = generatedText.substring(3);
          if (generatedText.endsWith("```")) {
            generatedText = generatedText.substring(
              0,
              generatedText.length - 3
            );
          }
          Logger.log("Removed markdown code fences (simple).");
        }
        // Ensure the content starts with <!DOCTYPE html>
        if (!generatedText.trim().toLowerCase().startsWith("<!doctype html>")) {
          Logger.log(
            "Warning: Generated text did not start with <!DOCTYPE html>. Prepending might be needed or prompt adjustment."
          );
          // Depending on strictness, you might return an error or try to use it anyway.
        }
        return { success: true, htmlContent: generatedText.trim() };
      } else {
        // Handle cases where generation might be blocked or empty
        let errorReason = data?.candidates?.[0]?.finishReason;
        let safetyRatings = JSON.stringify(
          data?.candidates?.[0]?.safetyRatings
        );
        let errorMessage = `Gemini response OK but no text content found. Finish Reason: ${
          errorReason || "N/A"
        }. Safety Ratings: ${safetyRatings || "N/A"}.`;
        if (!data?.candidates)
          errorMessage =
            "Gemini response OK but structure malformed (no candidates field).";
        Logger.log(
          `Warning: ${errorMessage} Response: ${responseBody.substring(
            0,
            500
          )}...`
        ); // Log part of body
        return { success: false, error: errorMessage };
      }
    } else {
      Logger.log(
        `Error: Gemini API call failed (${responseCode}). Response: ${responseBody}`
      );
      // Use maskApiKey on the responseBody before logging/returning in error
      return {
        success: false,
        error: `Gemini API call failed (${responseCode}). Details: ${maskApiKey(
          responseBody.substring(0, 500)
        )}... See Logs for full details.`,
      };
    }
  } catch (error) {
    const originalErrorMessage = error.message || "Unknown error message";
    const originalStack = error.stack || "No stack trace available";

    const maskedErrorMessage = maskApiKey(originalErrorMessage);
    const maskedStack = maskApiKey(originalStack); // Mask stack trace too, just in case
    Logger.log(
      `Error during PDF conversion process: ${maskedErrorMessage}\n${maskedStack}`
    );
    return {
      success: false,
      error: `Exception during conversion: ${maskedErrorMessage}`,
    };
  }
}

/**
 * Posts a simple text message to the configured Google Chat webhook URL.
 * @param {string} message The text message to send.
 */
function postToChat(message) {
  const payload = JSON.stringify({ text: message });
  const options = {
    method: "post",
    contentType: "application/json; charset=UTF-8",
    payload: payload,
    muteHttpExceptions: true,
  };

  try {
    // Use the passed webhookUrl
    const response = UrlFetchApp.fetch(CHAT_WEBHOOK_URL, options);
    if (response.getResponseCode() >= 400) {
      Logger.log(
        `Chat notification failed. URL: ${CHAT_WEBHOOK_URL.substring(
          0,
          60
        )}... Response code: ${response.getResponseCode()}, Response: ${response.getContentText()}`
      );
    }
  } catch (error) {
    Logger.log(`Failed to send message to Chat: ${error.message}`);
  }
}

/**
 * Masks API keys found in a string.
 * Looks for patterns like "?key=XXX" or "&key=XXX" and replaces the key value.
 * @param {string} text The string potentially containing an API key.
 * @return {string} The string with the API key masked.
 */
function maskApiKey(text) {
  if (typeof text !== "string") {
    return text; // Return non-strings as is
  }
  // This regex looks for "?key=" or "&key=" followed by any characters
  // that are NOT "&" or space (to avoid consuming subsequent parameters or parts of message)
  // It replaces the key part with "REDACTED".
  // The ($1) captures the preceding "?" or "&" and puts it back.
  return text.replace(/([?&])key=[^&\s]+/, "$1key=REDACTED");
}

/**
 * Utility function to run manually ONCE to clear the stored file list.
 */
function resetKnownFilesList() {
  PropertiesService.getScriptProperties().deleteProperty(knownFileIds);
  Logger.log("Known files list has been reset.");
}
