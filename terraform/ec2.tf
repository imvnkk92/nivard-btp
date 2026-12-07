# ec2.tf - Serveur backend NIVARD sur AWS

# Clé SSH pour se connecter au serveur
resource "aws_key_pair" "nivard" {
  key_name   = "nivard-key"
  public_key = file("~/.ssh/nivard.pub")
}

# Instance EC2 - le serveur backend
resource "aws_instance" "backend" {
  ami                    = "ami-018ced63cf0e10415"  # Amazon Linux 2023 eu-west-3
  instance_type          = "t3.micro"               # Free tier eligible
  subnet_id              = aws_subnet.public.id
  vpc_security_group_ids = [aws_security_group.backend.id]
  key_name               = aws_key_pair.nivard.key_name

  user_data = <<-EOF
    #!/bin/bash
    yum update -y
    yum install -y docker
    systemctl start docker
    systemctl enable docker
    usermod -aG docker ec2-user
  EOF

  tags = {
    Name    = "nivard-btp"
    Project = "nivard-btp"
  }
}

# IP publique fixe pour le serveur
resource "aws_eip" "backend" {
  instance = aws_instance.backend.id
  domain   = "vpc"

  tags = {
    Name = "nivard-backend-eip"
  }
}

# Afficher l'IP publique après création
output "backend_ip" {
  value       = aws_eip.backend.public_ip
  description = "IP publique du serveur backend"
}

resource "aws_ecr_repository" "nivard_btp" {
  name         = "nivard-btp"
  force_delete = true
}