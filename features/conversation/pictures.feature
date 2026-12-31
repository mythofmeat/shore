Feature: Pictures, sound and video
  Models differ in the pictures, sound and video they take. Shore makes a
  picture small enough before a model sees it, and tells the model in words
  what it can't be sent. The character can put all three in its replies too.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"

  Rule: The model is sent a smaller copy of a picture that is too large

    Scenario: The user sends a large photo
      Given the config says nothing about images
      When the user sends a photo of 4000 by 3000 pixels
      Then the model is sent a copy with no side over 2000 pixels, in at most 750 kB
      And Shore keeps the photo as it was

    Scenario: The user chooses the size and the format
      Given the config has:
        """
        [images.upload]
        format = "webp"
        max_edge = 1000
        """
      When the user sends a PNG picture of 2000 by 1000 pixels
      Then the model is sent a WebP picture of 1000 by 500 pixels

    Scenario Outline: The user limits what a picture may cost or weigh
      Given images.upload.<setting> is <value>
      When the user sends a photo of 4000 by 3000 pixels
      Then the model is sent a copy that <limit>

      Examples:
        | setting    | value  | limit                                                   |
        | max_tokens | 400    | costs at most 400 tokens, by the way Claude counts them |
        | max_bytes  | 200000 | takes at most 200 kB                                    |

    Scenario Outline: The user chooses how a PNG copy is made
      Given images.upload.format is "png", and images.upload.<setting> is <value>
      When the user sends a photo of 4000 by 3000 pixels
      Then the model is sent a PNG picture that <result>

      Examples:
        | setting         | value | result                                                 |
        | png_palette     | true  | has at most 256 colours                                |
        | png_compression | 9     | is packed at PNG's highest level, which takes longer   |

    Scenario: A photo is small enough in pixels but not in bytes
      Given images.upload.format is "jpeg"
      When the user sends a photo of 2000 by 1500 pixels that takes 2 MB
      Then Shore lowers the quality of its copy step by step until the copy is small enough
      And it takes pixels away only if the lowest quality isn't enough

    Scenario: The user sends an animated GIF
      When the user sends an animated GIF
      Then the model is sent a still picture of it

    Scenario Outline: No setting takes a picture past what its model reads
      Given images.upload.max_edge is 8000, and ada's model is <model>
      When the user sends a picture 8000 pixels wide
      Then the model is sent the picture at most <width> pixels wide

      Examples:
        | model                            | width |
        | a Claude model on a Claude login | 2000  |
        | a Claude model on an API key     | 3000  |
        | another maker's model            | 8000  |

  Rule: A long thread sends only its newest pictures

    Scenario Outline: The thread has more pictures than a request can carry
      Given ada's model is <model>
      And "Garden" has over <count> pictures, or over <size> of them
      When the user sends their next message
      Then the model is sent the newest pictures
      And it is told, where the oldest ones were, that they are left out

      Examples:
        | model                                    | count | size  |
        | Claude 4.6 or later, on Claude's own API | 600   | 75 MB |
        | any other model that takes pictures      | 100   | 15 MB |

    Scenario: The same pictures stay out while more are added
      Given "Garden" has 101 small pictures, and the oldest 50 are left out
      When 49 more small pictures are added to the thread
      Then the same 50 are left out, and what the provider has cached of the thread still serves

  Rule: A model that takes no pictures isn't sent any

    Scenario: The user sends a picture to it
      Given ada's model takes no pictures
      When the user sends a message with a picture
      Then Shore refuses because the model takes no pictures
      And the message isn't kept

    Scenario: The thread already has pictures
      Given "Garden" has a picture, and the user has since chosen a model that takes none
      When the user sends their next message
      Then the model is told, where the picture was, that it takes no pictures

    Scenario Outline: Shore finds out that a model takes no pictures
      Given <what is known>
      When the model refuses a message because of a picture
      Then Shore asks it again without the picture, and warns the user of that
      And it knows from then on that the model takes no pictures

      Examples:
        | what is known                                        |
        | nothing says whether ada's model takes pictures      |
        | the provider's list says that ada's model takes them |

    Scenario: The user says that the model takes pictures after all
      Given Shore has found out that ada's model takes no pictures
      When the user runs "shore model setting supports_images true"
      Then the model is sent pictures again

  Rule: A picture that a reply points to is sent with the reply

    Scenario Outline: The character shows a picture
      Given ada has the picture "lamp.png" in its workspace
      When ada writes <words> in a reply
      Then the user sees the picture in the reply

      Examples:
        | words                 |
        | "![[lamp.png]]"       |
        | "![A lamp](lamp.png)" |

    Scenario: The picture is in another folder
      Given ada's workspace has the picture "house/lamp.png", and no other of that name
      When ada writes "![A lamp](lamp.png)" in a reply
      Then the user sees "house/lamp.png" in the reply

    Scenario: The character writes about how to show a picture
      When ada writes "![[lamp.png]]" as code in a reply
      Then the user sees those words and no picture

    Scenario: The file changes afterwards
      Given ada has shown "lamp.png" in a reply
      When ada draws "lamp.png" again, or deletes it
      Then the reply still shows the picture as it was

    Scenario Outline: What a reply can show
      Given ada has <file> in its workspace
      When ada points to it in a reply
      Then <outcome>

      Examples:
        | file                                               | outcome                              |
        | a PNG, JPEG, GIF or WebP picture of at most 64 MiB | it is sent with the reply            |
        | an MP4 or WebM video of at most 25 MiB             | it is sent with the reply            |
        | an MP3, M4A, WAV or FLAC sound of at most 64 MiB   | it is sent with the reply            |
        | a larger sound, or one in another format           | it is sent with the reply as an MP3  |
        | a larger picture or video                          | it isn't sent, and the user sees why |
        | an animated WebP picture of more than 8 MiB        | it isn't sent, and the user sees why |
        | a file of another kind                             | it isn't sent, and the user sees why |

    Scenario: The character is told of a picture that wasn't sent
      Given ada pointed to a picture in its last reply, and there is no such picture
      When the user sends their next message
      Then the model is told, above that message, which picture wasn't sent and why
      And it isn't told again with later messages

    Scenario: The character's own pictures aren't sent back to it
      Given ada has shown "lamp.png" in a reply, with the caption "A lamp"
      When the user sends their next message
      Then the model is told that it sent a picture with that caption, and isn't sent the picture

  Rule: Sound and video go only to a model that takes them

    Scenario Outline: The user changes the model
      Given ada has read an MP3 file and an MP4 file in "Garden", with a model that takes both
      And the user has since chosen <model>
      When the user sends their next message
      Then the model is sent <sent>
      And it is told in words of what it isn't sent

      Examples:
        | model                                        | sent                    |
        | a Gemini model on Google's API               | the sound and the video |
        | an OpenAI audio model                        | the sound               |
        | a model that OpenRouter lists as taking both | the sound and the video |
        | a Claude model                               | neither                 |

    Scenario: There is more sound and video than a request can carry
      Given ada's model takes sound
      And ada has read 40 MB of sound in "Garden"
      When the user sends their next message
      Then the model is sent the newest sounds, up to 30 MB
      And it is told, where the older ones were, that they are left out
