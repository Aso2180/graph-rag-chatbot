import pdf from 'pdf-parse';
import { readFile } from 'fs/promises';
import { getSession } from '@/lib/neo4j/client';

interface PDFChunk {
  content: string;
  pageNumber: number;
  startIndex: number;
  endIndex: number;
}

export async function processPDFForNeo4j(filePath: string, fileName: string) {
  console.log(`Starting PDF processing for: ${fileName}`);
  
  try {
    // PDFファイルを読み込み
    const dataBuffer = await readFile(filePath);
    
    // PDF解析
    const pdfData = await pdf(dataBuffer);
    console.log(`PDF parsed: ${pdfData.numpages} pages, ${pdfData.text.length} characters`);
    
    // メタデータ抽出
    const metadata = {
      title: pdfData.info?.Title || fileName,
      author: pdfData.info?.Author || 'Unknown',
      subject: pdfData.info?.Subject || '',
      keywords: pdfData.info?.Keywords || '',
      creationDate: pdfData.info?.CreationDate || new Date(),
      pageCount: pdfData.numpages,
      fileName: fileName,
      filePath: filePath
    };
    
    // テキストをチャンクに分割
    const chunks = splitTextIntoChunks(pdfData.text, 1000); // 1000文字ごとにチャンク分割
    
    // Neo4jに保存
    await savePDFToNeo4j(metadata, chunks);
    
    console.log(`PDF processing completed: ${chunks.length} chunks created`);
    return {
      success: true,
      metadata,
      chunkCount: chunks.length
    };
    
  } catch (error) {
    console.error('PDF processing error:', error);
    throw new Error(`Failed to process PDF: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}

function splitTextIntoChunks(text: string, chunkSize: number): PDFChunk[] {
  const chunks: PDFChunk[] = [];
  const sentences = text.split(/[。！？\.\!\?]+/);
  let currentChunk = '';
  let currentIndex = 0;
  let pageNumber = 1;
  
  for (const sentence of sentences) {
    const trimmedSentence = sentence.trim();
    if (!trimmedSentence) continue;
    
    // ページ番号の推定（改ページ文字で判断）
    const pageBreaks = (sentence.match(/\f/g) || []).length;
    pageNumber += pageBreaks;
    
    if (currentChunk.length + trimmedSentence.length > chunkSize && currentChunk.length > 0) {
      // 現在のチャンクを保存
      chunks.push({
        content: currentChunk.trim(),
        pageNumber: pageNumber,
        startIndex: currentIndex,
        endIndex: currentIndex + currentChunk.length
      });
      
      currentIndex += currentChunk.length;
      currentChunk = trimmedSentence + '。';
    } else {
      currentChunk += trimmedSentence + '。';
    }
  }
  
  // 最後のチャンクを保存
  if (currentChunk.trim()) {
    chunks.push({
      content: currentChunk.trim(),
      pageNumber: pageNumber,
      startIndex: currentIndex,
      endIndex: currentIndex + currentChunk.length
    });
  }
  
  return chunks;
}

async function savePDFToNeo4j(metadata: any, chunks: PDFChunk[]) {
  const session = getSession();
  
  try {
    // 1. Documentノードを作成
    const docResult = await session.run(
      `
      CREATE (d:Document {
        title: $title,
        author: $author,
        subject: $subject,
        keywords: $keywords,
        fileName: $fileName,
        source: $filePath,
        pageCount: $pageCount,
        createdAt: datetime(),
        uploadedAt: datetime()
      })
      RETURN d, elementId(d) as docId
      `,
      metadata
    );
    
    const docId = docResult.records[0].get('docId');
    console.log(`Document created with ID: ${docId}`);
    
    // 2. 各チャンクを保存
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      
      await session.run(
        `
        MATCH (d:Document) WHERE elementId(d) = $docId
        CREATE (c:Chunk {
          content: $content,
          pageNumber: $pageNumber,
          chunkIndex: $chunkIndex,
          startIndex: $startIndex,
          endIndex: $endIndex,
          createdAt: datetime()
        })
        CREATE (d)-[:CONTAINS {order: $chunkIndex}]->(c)
        `,
        {
          docId: docId,
          content: chunk.content,
          pageNumber: chunk.pageNumber,
          chunkIndex: i,
          startIndex: chunk.startIndex,
          endIndex: chunk.endIndex
        }
      );
    }
    
    // 3. エンティティ抽出（キーワードベース）
    const importantTerms = extractImportantTerms(chunks.map(c => c.content).join(' '));
    
    for (const term of importantTerms) {
      await session.run(
        `
        MATCH (d:Document) WHERE elementId(d) = $docId
        MERGE (e:Entity {name: $term, type: 'auto_extracted'})
        ON CREATE SET e.createdAt = datetime()
        MERGE (d)-[:MENTIONS]->(e)
        `,
        { docId: docId, term: term }
      );
    }
    
    // 4. 法的リスク関連のタグ付け
    const legalRiskKeywords = ['著作権', '肖像権', 'プライバシー', 'AI生成', '法的リスク', 'ライセンス', '商用利用'];
    const hasLegalRiskContent = chunks.some(chunk => 
      legalRiskKeywords.some(keyword => chunk.content.includes(keyword))
    );
    
    if (hasLegalRiskContent) {
      await session.run(
        `
        MATCH (d:Document) WHERE elementId(d) = $docId
        SET d.hasLegalRiskContent = true
        SET d:LegalDocument
        `,
        { docId: docId }
      );
    }
    
    console.log('Successfully saved PDF to Neo4j');
    
  } catch (error) {
    console.error('Failed to save PDF to Neo4j:', error);
    throw error;
  } finally {
    await session.close();
  }
}

function extractImportantTerms(text: string): string[] {
  // 重要な用語を抽出（簡易版）
  const importantPatterns = [
    /AI生成[コンテンツ動画画像音声]*/g,
    /[A-Za-z]+\s*[A-Za-z]*(?:AI|生成)/g,
    /(?:Veo|Canva|Suno|Runway|Sora)/g,
    /(?:著作権|肖像権|プライバシー権|知的財産権)/g,
    /(?:ディープフェイク|フェイク動画)/g
  ];
  
  const terms = new Set<string>();
  
  for (const pattern of importantPatterns) {
    const matches = text.match(pattern) || [];
    matches.forEach(match => {
      if (match.length > 2 && match.length < 50) {
        terms.add(match.trim());
      }
    });
  }
  
  return Array.from(terms);
}