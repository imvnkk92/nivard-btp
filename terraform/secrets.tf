resource "aws_secretsmanager_secret" "db_password" {
  name                    = "nivard/db-password"
  recovery_window_in_days = 7
}

resource "aws_iam_role_policy" "read_db_secret" {
  name = "nivard-read-db-secret"
  role = "nivard-ec2-role2"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = aws_secretsmanager_secret.db_password.arn
    }]
  })
}