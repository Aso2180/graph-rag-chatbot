import { NextRequest, NextResponse } from 'next/server';
import { writeFile } from 'fs/promises';
import { join } from 'path';

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json(
        { error: 'No file uploaded' },
        { status: 400 }
      );
    }

    // PDF形式のチェック
    if (file.type !== 'application/pdf') {
      return NextResponse.json(
        { error: 'Only PDF files are allowed' },
        { status: 400 }
      );
    }

    // ファイルサイズチェック (10MB制限)
    if (file.size > 10 * 1024 * 1024) {
      return NextResponse.json(
        { error: 'File size too large. Maximum 10MB allowed.' },
        { status: 400 }
      );
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    // アップロードディレクトリを作成
    const uploadDir = join(process.cwd(), 'uploads');
    const fileName = `${Date.now()}-${file.name.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
    const filePath = join(uploadDir, fileName);

    // ディレクトリが存在しない場合は作成
    try {
      await writeFile(filePath, buffer);
    } catch (error) {
      // ディレクトリが存在しない場合
      const fs = require('fs');
      if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
        await writeFile(filePath, buffer);
      } else {
        throw error;
      }
    }

    // TODO: ここでPDF処理を行う
    // - PDF解析
    // - Neo4jへの保存
    // - ベクトル化
    await processPDFForGraphRAG(filePath, fileName);

    return NextResponse.json({
      message: 'File uploaded successfully',
      fileName,
      fileSize: file.size,
      status: 'processing'
    });

  } catch (error) {
    console.error('Upload error:', error);
    return NextResponse.json(
      { error: 'Upload failed' },
      { status: 500 }
    );
  }
}

async function processPDFForGraphRAG(filePath: string, fileName: string) {
  try {
    const { processPDFForNeo4j } = await import('@/lib/pdf/processor');
    const result = await processPDFForNeo4j(filePath, fileName);
    console.log(`PDF processing completed: ${fileName}`, result);
    return result;
  } catch (error) {
    console.error(`PDF processing failed: ${fileName}`, error);
    throw error;
  }
}