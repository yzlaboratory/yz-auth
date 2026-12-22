import { GetParametersByPathCommand, SSMClient } from '@aws-sdk/client-ssm'

const prefix = process.env.SSM_PREFIX

if (prefix) {
  const client = new SSMClient()
  const path = `${prefix.replace(/\/$/, '')}/`

  for (let attempt = 0; ; attempt += 1) {
    try {
      let nextToken: string | undefined

      do {
        const page = await client.send(
          new GetParametersByPathCommand({
            Path: path,
            Recursive: true,
            WithDecryption: true,
            ...(nextToken ? { NextToken: nextToken } : {}),
          }),
        )

        for (const parameter of page.Parameters ?? []) {
          const key = parameter.Name?.split('/').pop()

          if (key && parameter.Value !== undefined) {
            process.env[key] = parameter.Value
          }
        }

        nextToken = page.NextToken
      } while (nextToken)

      break
    } catch (error) {
      if (attempt >= 5) {
        throw error
      }

      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
  }
}
