# security-groups.tf - Firewall NIVARD sur AWS

# Security Group pour le backend EC2
resource "aws_security_group" "backend" {
  name        = "nivard-backend-sg"
  description = "Firewall pour le serveur backend NIVARD"
  vpc_id      = aws_vpc.nivard.id

  # Autoriser HTTP depuis internet
  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # Autoriser HTTPS depuis internet
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # Autoriser l'app sur port 3000 depuis internet
  ingress {
    from_port   = 3000
    to_port     = 3000
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # Autoriser SSH uniquement depuis ton IP
  ingress {
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  # Autoriser tout le trafic sortant
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "nivard-backend-sg"
  }
}

# Security Group pour la base de données RDS
resource "aws_security_group" "database" {
  name        = "nivard-database-sg"
  description = "Firewall pour la base de donnees NIVARD"
  vpc_id      = aws_vpc.nivard.id

  # Autoriser PostgreSQL uniquement depuis le backend
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.backend.id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "nivard-database-sg"
  }
}