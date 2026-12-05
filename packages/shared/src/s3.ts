import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

export function createS3(): S3Client {
  return new S3Client({
    region: process.env.S3_REGION ?? 'us-east-1',
    endpoint: process.env.S3_ENDPOINT ?? 'http://localhost:9000',
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? 'minio',
      secretAccessKey: process.env.S3_SECRET_KEY ?? 'minio-demo-secret',
    },
  });
}

export function bucketName(): string {
  return process.env.S3_BUCKET ?? 'pariksha';
}

export async function ensureBucket(client: S3Client): Promise<void> {
  const bucket = bucketName();
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export async function putObject(client: S3Client, key: string, body: Buffer, contentType: string): Promise<void> {
  await client.send(new PutObjectCommand({
    Bucket: bucketName(),
    Key: key,
    Body: body,
    ContentType: contentType,
  }));
}

export async function getObject(client: S3Client, key: string): Promise<Buffer> {
  const result = await client.send(new GetObjectCommand({ Bucket: bucketName(), Key: key }));
  const bytes = await result.Body?.transformToByteArray();
  if (!bytes) throw new Error(`empty object ${key}`);
  return Buffer.from(bytes);
}
