Feature: Backups of everything
  "shore export --all" copies all of Shore into a folder on the computer where
  the user runs it: every character with its conversations, workspace and
  pictures, the config and Shore's own data. That folder is the backup, and
  "shore import" brings back from it what a Shore doesn't have.

  Rule: A backup is one folder that is brought up to date

    Scenario: The first backup
      Given the characters "ada" and "bea"
      And there is no folder "shore-backup"
      When the user runs "shore export --all"
      Then the folder "shore-backup" is made, with both characters, the config and Shore's data

    Scenario: The next one only fetches what changed
      Given the character "ada", and a backup from yesterday in the folder "shore-backup"
      And one file in ada's workspace has changed since
      When the user runs "shore export --all"
      Then only that file and the changed parts of the database are downloaded
      And the folder is again a whole backup

    Scenario: What Shore no longer has leaves the backup
      Given the character "ada", and a backup that has the file "old.md" from its workspace
      And ada has deleted that file since
      When the user backs up into the same folder again
      Then "old.md" is gone from the backup
      And a file that the user put in the folder is still there

    Scenario: The user starts the folder over
      Given the folder "shore-backup" has a backup
      When the user runs "shore export --all --full"
      Then everything is downloaded again

    Scenario: A folder with other things in it is left alone
      Given the folder "photos" has files of the user's in it
      When the user runs "shore export --all -o photos"
      Then the command fails, because the folder isn't empty and isn't a backup
      And nothing in it changes

  Rule: A backup is either whole or refused

    Scenario Outline: The update doesn't arrive whole
      Given the folder "shore-backup" has a backup
      When the user backs up again and <fault>
      Then the command fails
      And the backup is as it was before

      Examples:
        | fault                        |
        | the download is cut short    |
        | the database arrives damaged |

    Scenario: The computer stops while the folder is being updated
      Given an update was downloaded in full, but was only partly in place
      When the user backs up into the same folder again
      Then the earlier update is finished first

    Scenario: A file changes while it is being read
      When a file changes at the moment that the backup reads it
      Then the backup fails, names the file and says to try again

    Scenario: A reply is being written
      Given a character is writing a reply
      When the user runs "shore export --all"
      Then the backup is made as soon as the reply is finished
      And a message sent meanwhile is answered when Shore's data has been read

  Rule: Keys are only in a backup when the user asks for them

    Scenario Outline: They are left out
      Given an API key <is kept>
      When the user runs "shore export --all"
      Then the key is not in the backup
      And the user is told so, and how to include it

      Examples:
        | is kept                   |
        | was saved with Shore      |
        | is in the config's ".env" |

    Scenario Outline: The user wants them included
      Given an API key <is kept>
      When the user runs "shore export --all --include-secrets"
      Then the key is in the backup, in plain text

      Examples:
        | is kept                   |
        | was saved with Shore      |
        | is in the config's ".env" |

    Scenario: The command line's sign-in is always left out
      Given the command line is signed in to Shore on the computer that Shore runs on
      When the user runs "shore export --all --include-secrets"
      Then the backup doesn't have that sign-in

    Scenario: The sign-ins of agy are always left out
      Given agy is signed in
      When the user runs "shore export --all --include-secrets"
      Then the backup has neither agy's sign-in nor its sessions

  Rule: Importing a backup adds what is missing and never overwrites

    Scenario: Some of it is already there
      Given a backup has the characters "ada" and "bea", and the file "conf.d/extra.toml"
      And this Shore has the character "bea" and no file "conf.d/extra.toml"
      When the user runs "shore import shore-backup"
      Then this Shore has ada, with its conversations, workspace, reminders and pictures
      And "conf.d/extra.toml" is there
      And bea is as it was
      And the user is told what was imported and what was left alone

    Scenario Outline: This Shore has a config of its own
      Given this Shore's "config.toml" is <as it is>
      When the user imports a backup with another "config.toml"
      Then this Shore has <the config>

      Examples:
        | as it is                               | the config            |
        | the one that Shore made at first start | the one in the backup |
        | one that the user has changed          | its own, as it was    |

    Scenario: The computer runs out of space during an import
      When an import of a backup breaks off in the middle of a file
      Then the part of the file is removed, so that the next import brings the whole file

    Scenario: The backup came without the stored keys
      Given a backup that was made without the API keys
      When the user imports it
      Then the user is told that they have to add the keys again

    Scenario: A backup that an earlier version of Shore made as one file
      Given "shore-backup.tar.gz" is a backup from the time when Shore made a backup as one file
      When the user runs "shore import shore-backup.tar.gz"
      Then the characters, the config and the data in it are imported as from a newer backup

    Scenario: Everything is there already
      Given this Shore has everything that is in the backup
      When the user imports it
      Then nothing changes
      And the user is told that there was nothing to import

    Scenario: A password and sign-ins are not brought back
      Given a backup of a Shore with a password and signed-in devices
      When the user imports it into another Shore
      Then the password and the sign-ins of the other Shore stay as they are

    Scenario: A character in the backup can't be restored
      Given a backup has the characters "ada" and "bea", and bea's part of it is damaged
      When the user imports it
      Then ada is restored
      And the import fails, and says that ada was restored and why bea wasn't
